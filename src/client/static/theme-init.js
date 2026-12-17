// Terapkan tema tersimpan sebelum CSS/React dimuat, supaya tidak ada kedipan.
// Default light. Hanya nilai 'dark' yang diterapkan sebagai dark. Lihat lib/theme.ts.
// Dibuat file terpisah (bukan inline) karena CSP produksi memakai script-src 'self'.
try {
  document.documentElement.dataset.theme = localStorage.getItem('portal:theme') === 'dark' ? 'dark' : 'light';
} catch (e) {}
