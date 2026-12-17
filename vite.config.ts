import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // public/ dilayani backend langsung (landing.html), jadi tidak disalin ke dist/client.
  // src/client/static/ berisi aset statis SPA (mis. theme-init.js) dan disalin ke root dist/client.
  publicDir: 'src/client/static',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src/client', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4010',
      '/mcp': 'http://127.0.0.1:4010',
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
});
