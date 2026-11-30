/**
 * Writes `catalogue/sdi-rules.json`, the SdI rule catalogue the docs site (PR-12) and the developer docs
 * (PR-60) turn into one page per SdI rejection code, from `src/rules.ts`.
 *
 *   npm run catalogue:gen -w @openfatture/fatturapa     write the file
 *   npm run catalogue:check -w @openfatture/fatturapa   exit 1 when the committed file differs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sdiRuleCatalogue } from '../src/rules.js';

export const CATALOGUE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../catalogue/sdi-rules.json');
export const renderCatalogue = () => `${JSON.stringify(sdiRuleCatalogue(), null, 2)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const content = renderCatalogue();
  if (process.argv.includes('--check')) {
    let committed = '';
    try { committed = readFileSync(CATALOGUE_FILE, 'utf8'); } catch { /* missing */ }
    if (committed !== content) { console.error('catalogue/sdi-rules.json is stale: run npm run catalogue:gen -w @openfatture/fatturapa'); process.exitCode = 1; }
    else console.log('catalogue: up to date');
  } else {
    writeFileSync(CATALOGUE_FILE, content);
    console.log(`catalogue: wrote ${sdiRuleCatalogue().rules.length} rules`);
  }
}
