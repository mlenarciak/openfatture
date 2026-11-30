import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scriptHash } from '../../src/docs-site.js';

/** A synthetic inline script standing in for Starlight's theme script, and its CSP hash. */
export const FIXTURE_SCRIPT = "(() => { document.documentElement.dataset.theme = 'dark'; })();";
export const FIXTURE_SCRIPT_HASH = scriptHash(FIXTURE_SCRIPT);

export const fixturePage = (title: string, scripts: string[] = [FIXTURE_SCRIPT]) => `<!doctype html><title>${title}</title>${scripts.map(script => `<script>${script}</script>`).join('')}`;

/** Tiny stand-ins for the web and docs builds and the docs CSP allowlist: offline tests never run Vite or Astro. */
export function siteFixture(prefix = 'site') {
  const base = mkdtempSync(path.join(os.tmpdir(), `openfatture-${prefix}-`));
  const webDirectory = path.join(base, 'web');
  mkdirSync(webDirectory);
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const docsDirectory = path.join(base, 'docs');
  for (const locale of ['it', 'en']) {
    mkdirSync(path.join(docsDirectory, locale), { recursive: true });
    writeFileSync(path.join(docsDirectory, locale, 'index.html'), fixturePage(`OpenFatture docs ${locale}`));
  }
  writeFileSync(path.join(docsDirectory, '404.html'), fixturePage('Pagina non trovata · Page not found'));
  const docsCspAllowlist = path.join(base, 'csp-hashes.json');
  writeFileSync(docsCspAllowlist, JSON.stringify({ scripts: [{ hash: FIXTURE_SCRIPT_HASH, source: 'test fixture: the synthetic theme script' }] }));
  return { webDirectory, docsDirectory, docsCspAllowlist };
}
