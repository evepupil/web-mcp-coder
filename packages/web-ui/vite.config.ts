import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const DAEMON_TARGET = 'http://127.0.0.1:17880';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 17888,
    proxy: {
      '/api': {
        target: DAEMON_TARGET,
        changeOrigin: true,
      },
      '/ui-config.json': {
        target: DAEMON_TARGET,
        changeOrigin: true,
      },
      '/ws': {
        target: DAEMON_TARGET,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
