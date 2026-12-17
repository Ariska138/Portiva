// Aturan endpoint "ask" untuk Caddy (on-demand TLS). Caddy bertanya sebelum menerbitkan sertifikat untuk sebuah host.
// Jawab 200 hanya jika host berbentuk `<label>.<base>` dan project-nya terdaftar di portal. Dengan begitu
// subdomain acak tidak bisa membuat sertifikat. Lihat docs/integrasi-finlupdb.md.

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// Hanya Caddy di mesin yang sama yang boleh bertanya: koneksi dari loopback dan tanpa header penerusan.
// Permintaan dari internet yang diteruskan Caddy selalu membawa salah satu header ini, jadi ditolak.
export function isLocalAskRequest(
  remoteAddress: string | undefined,
  forwardingHeaders: { forwardedFor?: string; realIp?: string; forwarded?: string },
): boolean {
  if (!remoteAddress || !LOOPBACK.has(remoteAddress)) return false;
  return !forwardingHeaders.forwardedFor && !forwardingHeaders.realIp && !forwardingHeaders.forwarded;
}
