import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The SPA talks to Express only through the same-origin /api path. In
// development Vite forwards that path to the API, so session cookies stay
// first-party and the Origin header (http://localhost:5173) keeps matching the
// server's CLIENT_ORIGIN for the CSRF check.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: false,
      },
    },
  },
});
