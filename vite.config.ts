import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('./src/web', import.meta.url));
const outDir = fileURLToPath(new URL('./dist/web', import.meta.url));
// `npm run dev:web` proxies the API and the Spotify callback to the server (`npm run dev`, default port 8888).
const target = `http://127.0.0.1:${process.env.PORT ?? '8888'}`;

export default defineConfig({
  root,
  plugins: [react()],
  build: { outDir, emptyOutDir: true },
  server: {
    proxy: {
      '/api': { target },
      '/callback': { target },
    },
  },
});
