import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// WEB_PORT / API_PORT let several checkouts (e.g. worktrees) run dev servers side by side.
const webPort = Number(process.env.WEB_PORT || 5173);
const api = `http://127.0.0.1:${Number(process.env.API_PORT || 3001)}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: webPort, strictPort: true, proxy: { '/api': api, '/v1': api, '/health': api } },
});
