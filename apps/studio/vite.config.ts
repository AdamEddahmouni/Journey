import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  server: {
    // The Studio API runs separately (`pnpm journey studio`, 127.0.0.1:4317).
    // Proxying keeps the UI's relative /api requests working under hot reload.
    proxy: {
      // changeOrigin rewrites Host to the API's own address; the API only
      // accepts loopback Hosts on its listening port.
      '/api': { target: 'http://127.0.0.1:4317', changeOrigin: true },
    },
  },
});
