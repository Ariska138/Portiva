const tokenGetter: { current: (() => Promise<string | null>) | null } = { current: null };

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(status: number, message: string, data: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

// Opsi request. Body boleh objek biasa (akan di-JSON-kan), atau FormData/Blob/string yang dikirim apa adanya.
export interface ApiInit extends Omit<RequestInit, 'body'> {
  body?: unknown;
}

export function setTokenGetter(getter: (() => Promise<string | null>) | null): void {
  tokenGetter.current = getter;
}

async function withAuth(headers: Headers): Promise<Headers> {
  const token = tokenGetter.current ? await tokenGetter.current() : null;
  if (token) headers.set('authorization', `Bearer ${token}`);
  return headers;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') {
    return data.error;
  }
  return `Permintaan gagal (${status}).`;
}

function notifyUnauthorized(status: number): void {
  if (status === 401) window.dispatchEvent(new Event('portal:unauthorized'));
}

function encodeBody(body: unknown, headers: Headers): BodyInit | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string' || body instanceof FormData || body instanceof Blob) return body as BodyInit;
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  return JSON.stringify(body);
}

export async function api<T = unknown>(path: string, init: ApiInit = {}): Promise<T> {
  const { body, ...rest } = init;
  const headers = new Headers(rest.headers);
  const encoded = encodeBody(body, headers);
  await withAuth(headers);

  const res = await fetch(path, { ...rest, body: encoded, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    notifyUnauthorized(res.status);
    throw new ApiError(res.status, errorMessage(data, res.status), data);
  }

  return data as T;
}

// Request dengan header Bearer yang mengembalikan Response mentah (SSE, unduhan, unggah QRIS).
export async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  await withAuth(headers);
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    notifyUnauthorized(res.status);
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    throw new ApiError(res.status, errorMessage(data, res.status), data);
  }
  return res;
}

// Gambar atau berkas yang butuh header Authorization: diambil lalu dijadikan URL lokal.
export async function fetchBlobUrl(path: string): Promise<string> {
  const res = await authFetch(path);
  return URL.createObjectURL(await res.blob());
}
