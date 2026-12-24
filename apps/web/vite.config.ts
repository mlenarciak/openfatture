import { IT_RULE_PACKS } from '../../packages/domain/rules/IT/index.ts';
import { foreignRules } from '../../packages/domain/src/foreign-purchase.ts';
import { catalogues } from './catalogues.ts';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cn as mergeTables } from 'cn/vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// WEB_PORT / API_PORT / DOCS_PORT let several checkouts (e.g. worktrees) run dev servers side by side.
const webPort = Number(process.env.WEB_PORT || 5173);
const api = `http://127.0.0.1:${Number(process.env.API_PORT || 3001)}`;
// /docs/ is a separate site (apps/docs); in production a CloudFront behaviour serves it from the same origin.
const docs = `http://127.0.0.1:${Number(process.env.DOCS_PORT || 4321)}`;

/**
 * The legal texts of the repository's legal/ directory (PR-24) at `/legal/<version>/<document>.<locale>.md`: served by
 * the dev server and emitted into the build as plain files, so they are fetched on the legal pages only and never
 * enter the JavaScript bundle. Their versions and the controller come from legal/legal.json, which the app imports; the
 * version in the path binds a text to the version the page shows, so a tab opened before a deploy never labels a new
 * text with the old version.
 */
function legalTexts(): Plugin {
  const directory = fileURLToPath(new URL('../../legal', import.meta.url));
  const version = (name: string) => (JSON.parse(readFileSync(path.join(directory, 'legal.json'), 'utf8')) as { documents: Record<string, { version: string }> }).documents[name.split('.')[0]!]?.version;
  const texts = () => readdirSync(directory).filter(name => /^[a-z]+\.(?:it|en)\.md$/.test(name)).map(name => `${version(name)}/${name}`);
  return {
    name: 'openfatture-legal-texts',
    configureServer(server) {
      // As in production (infra/src/spa-router.ts STATIC_PAGES): /status is the static status.html, not the app.
      server.middlewares.use((request, _response, next) => {
        if (/^\/status(?:\?|$)/.test(request.url ?? '')) request.url = request.url!.replace('/status', '/status.html');
        next();
      });
      server.middlewares.use('/legal/', (request, response, next) => {
        const name = (request.url ?? '').split('?')[0]!.slice(1);
        if (!texts().includes(name)) return next();
        response.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        response.end(readFileSync(path.join(directory, name.split('/')[1]!)));
      });
    },
    generateBundle() {
      for (const name of texts()) this.emitFile({ type: 'asset', fileName: `legal/${name}`, source: readFileSync(path.join(directory, name.split('/')[1]!), 'utf8') });
    },
  };
}

export default defineConfig({
  // Only the effective dates, versions, thresholds, rates, sources and reporting days are needed in this screen.
  define: { __FOREIGN_RULES__: JSON.stringify(foreignRules(IT_RULE_PACKS)) },
  plugins: [
    catalogues(), react(), tailwindcss(), legalTexts(),
    // Compile the Tailwind merge rules for this workspace. The same table is used for dev and production.
    mergeTables({ content: ['src/**/*.{ts,tsx}', 'index.html'], css: false, out: 'node_modules/.cache/openfatture/cn-tables.mjs' }),
  ],
  resolve: { alias: [
    { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    { find: /^cn$/, replacement: fileURLToPath(new URL('./cn.mjs', import.meta.url)) },
  ] },
  // One shared set of app icons and controls avoids separate requests and repeated module headers.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'controls', test: /node_modules[\\/]lucide-react[\\/]|[\\/]src[\\/]components[\\/]ui[\\/](button|input)\.tsx$/ },
            // Keep the related access screens together, without pulling their dependencies into the first load.
            { name: 'management', includeDependenciesRecursively: false,
              test: /[\\/]src[\\/]features[\\/](access[\\/](team|studio|dispatch|scopes)\.tsx?$|developers[\\/])/ },
          ],
        },
      },
    },
  },
  server: { port: webPort, strictPort: true, proxy: { '/api': api, '/v1': api, '/health': api, '^/docs(/|$)': docs } },
});
