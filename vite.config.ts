import { brotliCompressSync, gzipSync } from 'node:zlib';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function precompress(): Plugin {
  return {
    name: 'precompress-client',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (!/\.(html|js|css|json|svg|txt|wasm)$/.test(output.fileName))
            continue;
          const source = output.type === 'chunk' ? output.code : output.source;
          const bytes = Buffer.from(source);
          for (const [extension, compress] of [
            ['br', brotliCompressSync],
            ['gz', gzipSync],
          ] as const) {
            this.emitFile({
              type: 'asset',
              fileName: `${output.fileName}.${extension}`,
              source: compress(bytes),
            });
          }
        }
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  // The desktop build (`--mode standalone`) bundles into desktop/ for Tauri and
  // talks to a chosen server directly, so it needs no dev proxy.
  const standalone = mode === 'standalone';
  const env = loadEnv(mode, process.cwd(), '');
  const apiPort = process.env.PORT ?? env.PORT ?? '3000';
  return {
    plugins: [react(), tailwindcss(), precompress()],
    // Relative assets for the Tauri bundle; absolute for the served web app.
    base: standalone ? './' : '/',
    build: {
      outDir: standalone ? 'desktop/dist' : 'dist/client',
      // Preserve light-dark(): lowering it breaks runtime color-scheme changes.
      cssTarget: ['chrome123', 'firefox120', 'safari18'],
    },
    ...(standalone
      ? {}
      : {
          server: {
            host: '127.0.0.1',
            port: 5173,
            strictPort: true,
            proxy: {
              '/api': {
                target: `http://127.0.0.1:${apiPort}`,
                // Vite defaults changeOrigin to true, rewriting Host to the
                // target. That hides the dev origin from the API's same-origin
                // CSRF check and blocks every mutation. Preserve the browser's
                // Host so the proxied request reads as same-origin.
                changeOrigin: false,
              },
            },
          },
        }),
  };
});
