/**
 * Writes `catalogue/sandbox.json`, the sandbox reference data for the docs (PR-60) and `GET /v1/meta/sandbox`.
 *
 *   npm run catalogue:gen -w @openfatture/providers     write the file
 *   npm run catalogue:check -w @openfatture/providers   exit 1 when the committed file differs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxReference } from '../src/sandbox/reference.js';

export const CATALOGUE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../catalogue/sandbox.json');
export const renderCatalogue = () => `${JSON.stringify(sandboxReference(), null, 2)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const content = renderCatalogue();
  if (process.argv.includes('--check')) {
    let committed = '';
    try { committed = readFileSync(CATALOGUE_FILE, 'utf8'); } catch { /* missing */ }
    if (committed !== content) { console.error('catalogue/sandbox.json is stale: run npm run catalogue:gen -w @openfatture/providers'); process.exitCode = 1; }
    else console.log('catalogue: up to date');
  } else {
    writeFileSync(CATALOGUE_FILE, content);
    console.log('catalogue: wrote catalogue/sandbox.json');
  }
}
