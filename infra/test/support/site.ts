import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { docsContentSecurityPolicy } from '../../src/docs-site.js';

/** A synthetic inline-script hash standing in for Starlight's. */
export const FIXTURE_SCRIPT_HASH = `'sha256-${'A'.repeat(43)}='`;

/** Tiny stand-ins for the web and docs builds and the docs CSP record: offline tests never run Vite or Astro. */
export function siteFixture(prefix = 'site') {
  const base = mkdtempSync(path.join(os.tmpdir(), `openfatture-${prefix}-`));
  const webDirectory = path.join(base, 'web');
  mkdirSync(webDirectory);
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const docsDirectory = path.join(base, 'docs');
  mkdirSync(path.join(docsDirectory, 'it'), { recursive: true });
  writeFileSync(path.join(docsDirectory, 'it', 'index.html'), '<!doctype html><title>OpenFatture docs</title>');
  const docsCspFile = path.join(base, 'docs-csp.json');
  const scriptHashes = [FIXTURE_SCRIPT_HASH];
  writeFileSync(docsCspFile, JSON.stringify({ contentSecurityPolicy: docsContentSecurityPolicy(scriptHashes), scriptHashes, htmlFiles: 1 }));
  return { webDirectory, docsDirectory, docsCspFile };
}
