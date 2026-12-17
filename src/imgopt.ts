// Perkecil dan kompres gambar sebelum disimpan (modul Rust di native/imgopt, dikompilasi ke WebAssembly).
// File assets/imgopt.wasm dikomit ke repo, jadi VPS tidak butuh toolchain Rust.
// Membangun ulang: `pnpm build:wasm` (butuh rustup dengan target wasm32-unknown-unknown).
import { existsSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tipe WebAssembly minimal. Lib server (ES2023) tidak memuat DOM, jadi tipe globalnya tidak ada.
// Hanya deklarasi (tanpa kode): saat jalan, WebAssembly tetap objek global Node.
declare namespace WebAssembly {
  interface Memory {
    readonly buffer: ArrayBuffer;
  }
  interface Instance {
    readonly exports: object;
  }
  function instantiate(bytes: Buffer, imports: object): Promise<{ instance: Instance }>;
}

export const COMPRESSIBLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const IMAGE_MAX_DIM_MIN = 64;
export const IMAGE_MAX_DIM_MAX = 4096;
export const IMAGE_DEFAULT_QUALITY = 82;

interface ImgoptExports {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  compress(ptr: number, len: number, maxDim: number, quality: number): number;
  out_ptr(): number;
  release(): void;
}

// Mencari assets/imgopt.wasm dari folder file ini ke atas: berlaku di src/ (dev) dan dist/server/ (produksi).
function wasmPath(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = path.join(dir, 'assets', 'imgopt.wasm');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('assets/imgopt.wasm tidak ditemukan');
    dir = parent;
  }
}

let loading: Promise<ImgoptExports> | null = null;

// Impor WASI minimal. Modul hanya memakai random, waktu, dan keluar; tidak ada file atau jaringan.
// Dibuat dengan memori dari instance yang sedang berjalan.
function wasiImports(memoryOf: () => WebAssembly.Memory) {
  const view = () => new DataView(memoryOf().buffer);
  return {
    random_get(ptr: number, len: number): number {
      randomFillSync(new Uint8Array(memoryOf().buffer, ptr, len));
      return 0;
    },
    clock_time_get(_id: number, _precision: bigint, outPtr: number): number {
      view().setBigUint64(outPtr, BigInt(Date.now()) * 1_000_000n, true);
      return 0;
    },
    environ_sizes_get(countPtr: number, sizePtr: number): number {
      view().setUint32(countPtr, 0, true);
      view().setUint32(sizePtr, 0, true);
      return 0;
    },
    environ_get(): number {
      return 0;
    },
    // Keluaran wasm (stdout/stderr) dibuang. Tidak ada yang dibaca dari sini.
    fd_write(_fd: number, _iovs: number, _iovsLen: number, nwrittenPtr: number): number {
      view().setUint32(nwrittenPtr, 0, true);
      return 0;
    },
    proc_exit(code: number): never {
      throw new Error(`imgopt keluar dengan kode ${code}`);
    },
  };
}

function load(): Promise<ImgoptExports> {
  loading ??= readFile(wasmPath())
    .then(async (bytes) => {
      let memory: WebAssembly.Memory | null = null;
      const { instance } = await WebAssembly.instantiate(bytes, {
        wasi_snapshot_preview1: wasiImports(() => memory!),
      });
      const exports = instance.exports as unknown as ImgoptExports;
      memory = exports.memory;
      exports._initialize?.();
      return exports;
    })
    .catch((err) => {
      loading = null;
      throw err;
    });
  return loading;
}

// Mengembalikan gambar hasil kompresi, atau null bila tidak perlu/tidak bisa diubah
// (format tidak didukung, data rusak, atau hasil justru lebih besar). Pemanggil menyimpan file asli.
// CATATAN: proses ini sinkron di sisi WebAssembly; gambar besar menahan event loop sebentar.
export async function compressImage(input: Buffer, maxDim: number, quality = IMAGE_DEFAULT_QUALITY): Promise<Buffer | null> {
  if (input.byteLength === 0) return null;
  const wasm = await load();
  const ptr = wasm.alloc(input.byteLength);
  let n: number;
  try {
    new Uint8Array(wasm.memory.buffer, ptr, input.byteLength).set(input);
    n = wasm.compress(ptr, input.byteLength, maxDim, quality);
  } finally {
    wasm.dealloc(ptr, input.byteLength);
  }
  if (n <= 0) return null;
  // Salin dari memori wasm sebelum dibebaskan.
  const out = Buffer.from(new Uint8Array(wasm.memory.buffer, wasm.out_ptr(), n));
  wasm.release();
  return out;
}

// Tipe konten dari tanda awal file. Dipakai untuk hasil kompresi (formatnya tetap sama dengan asli).
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}
