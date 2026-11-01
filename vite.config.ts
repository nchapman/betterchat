import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiPort = process.env.PORT ?? env.PORT ?? '3000';
  return {
    plugins: [react()],
    // Relative assets also work in a future embedded desktop shell.
    base: './',
    build: { outDir: 'dist/client' },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': `http://127.0.0.1:${apiPort}`,
        '/healthz': `http://127.0.0.1:${apiPort}`,
      },
    },
  };
});
