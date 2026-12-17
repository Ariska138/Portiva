// Halaman persetujuan OAuth untuk klien MCP (mis. mcp-remote). Dibuka dari /oauth/authorize
// setelah parameter divalidasi server. Akun harus sudah masuk (route ini ada di dalam ProtectedShell).
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, ErrorText, H3, Hint, PageTitle } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';

interface AuthorizeInfo {
  client: { id: string; name: string };
  scopes: string[];
  redirectUri: string;
  resource: string;
  state: string;
}

interface DecisionResult {
  redirect: string;
}

const SCOPE_TEXT: Record<string, string> = {
  read: 'Membaca daftar project, skema, dan contoh data tabel',
  write: 'Mengubah data tabel (INSERT, UPDATE, DELETE). Hanya untuk developer',
};

const OAUTH_PARAMS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'scope',
  'state',
  'code_challenge',
  'code_challenge_method',
  'resource',
] as const;

export default function McpAuthorizePage() {
  const [searchParams] = useSearchParams();
  // Hanya parameter OAuth yang diteruskan ke server; sisanya diabaikan.
  const params: Record<string, string> = {};
  for (const key of OAUTH_PARAMS) {
    const value = searchParams.get(key);
    if (value) params[key] = value;
  }
  const query = new URLSearchParams(params).toString();

  const info = useQuery({
    queryKey: ['oauth', 'authorize', query],
    queryFn: () => api<AuthorizeInfo>(`/api/oauth/authorize?${query}`),
    retry: false,
    staleTime: 0,
  });

  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'deny') =>
      api<DecisionResult>('/api/oauth/authorize', { method: 'POST', body: { ...params, decision } }),
    onSuccess: (result) => {
      // Kembali ke aplikasi klien (redirect_uri) dengan code atau error.
      window.location.assign(result.redirect);
    },
  });

  return (
    <div className="grid gap-6">
      <PageTitle title="Izinkan akses MCP" />
      <Card>
        {info.isPending && <Hint>Memeriksa permintaan…</Hint>}
        {info.isError && <ErrorText>{messageOf(info.error)}</ErrorText>}
        {info.data && (
          <div className="grid gap-4">
            <H3>{info.data.client.name}</H3>
            <p className="text-sm">
              Aplikasi ini meminta akses ke database PostgreSQL di portal dengan akun Anda. Akses hanya mengikuti hak
              akun ini: project milik Anda (atau semua project jika akun developer).
            </p>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Izin yang diminta</p>
              <ul className="grid list-disc gap-1 pl-5 text-sm">
                {info.data.scopes.map((scope) => (
                  <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>
                ))}
              </ul>
            </div>
            <Hint>
              Setelah disetujui, aplikasi menerima token akses yang berlaku 1 jam dan token penyegar 30 hari. Anda bisa
              mencabut akses kapan saja. Kirim ke: {info.data.redirectUri}
            </Hint>
            {decide.isError && <ErrorText>{messageOf(decide.error)}</ErrorText>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate('deny')}>
                Tolak
              </Button>
              <Button disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
                Izinkan
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
