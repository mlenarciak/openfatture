import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLOUDFRONT_CSP_MAX_LENGTH, scriptHash } from '../../infra/src/docs-site.js';
import { createDocsServer } from '../docs-serve.js';
import { checkBuildParity, checkFiscal, checkLinks, checkParity, docsFile, listField, readPages } from '../docs-site-check.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-site-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const tsx = path.join(repoRoot, 'node_modules/.bin/tsx');
const docsCsp = (dist: string, allowlist: string) => spawnSync(tsx, [path.join(repoRoot, 'scripts/docs-csp.ts'), '--dist', dist, '--allowlist', allowlist], { encoding: 'utf8' });

test('docs-csp, after astro build, fails on an inline script the allowlist does not name and passes once it is listed', () => {
  const page = (body: string) => `<html><script>${body}</script></html>`;
  const dist = tree({ 'it/index.html': page('a()'), 'en/index.html': page('a()'), 'it/guides/x/index.html': page('b()') });
  const listed = (bodies: string[]) => tree({ 'csp-hashes.json': JSON.stringify({ scripts: bodies.map(body => ({ hash: scriptHash(body), source: `test script ${body}` })) }) });
  const refused = docsCsp(dist, path.join(listed(['a()']), 'csp-hashes.json'));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, new RegExp(`it/guides/x/index\\.html: inline script ${scriptHash('b()').replace(/[+/]/g, '\\$&')} is not in apps/docs/csp-hashes\\.json`));
  const passed = docsCsp(dist, path.join(listed(['a()', 'b()']), 'csp-hashes.json'));
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, new RegExp(`2 allowlisted inline script hashes across 3 pages; CSP \\d+/${CLOUDFRONT_CSP_MAX_LENGTH} characters`));
});

test('docs-serve answers like CloudFront: the 404 page for a missing or malformed key, never a crash', async () => {
  const dist = tree({ 'it/index.html': '<h1>it</h1>', '404.html': '<h1>Pagina non trovata · Page not found</h1>' });
  const server = createDocsServer({ dist, csp: "default-src 'self'" }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const page = await fetch(`${base}/docs/it/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), "default-src 'self'");
    for (const missing of ['/docs/it/nope/', '/docs/fr/', '/docs/%E0%A4%A', '/docs/..%2f..%2fpackage.json', '/docs/%2e%2e/%2e%2e/package.json']) {
      const response = await fetch(`${base}${missing}`);
      assert.equal(response.status, 404, missing);
      assert.match(await response.text(), /Page not found/, missing);
    }
    assert.equal((await fetch(`${base}/docs/it/`)).status, 200, 'the server is still up');
  } finally {
    server.close();
  }
});

const frontmatter = (fields = '') => `---\ntitle: Page\n${fields}---\nBody\n`;
const ISSUE = 'translation_issue: https://github.com/mlenarciak/openfatture/issues/11\n';

test('parity: each page has its counterpart, or a pending translation with an issue link', () => {
  const content = tree({
    'it/index.mdx': frontmatter(), 'en/index.mdx': frontmatter(),
    'it/guides/both.md': frontmatter(), 'en/guides/both.md': frontmatter(),
    'it/guides/only-it.md': frontmatter(),
    'en/guides/pending.md': frontmatter(`translation_pending: true\n${ISSUE}`),
    'en/guides/no-issue.md': frontmatter('translation_pending: true\n'),
    'en/guides/bad-issue.md': frontmatter("translation_pending: true\ntranslation_issue: 'https://example.invalid/issues/1'\n"),
    'it/guides/stray-issue.md': frontmatter(ISSUE), 'en/guides/stray-issue.md': frontmatter(),
    'orphan.md': frontmatter(),
  });
  const { pages, problems } = readPages(content);
  assert.deepEqual(problems, ['orphan.md: every page belongs under it/ or en/']);
  assert.deepEqual(checkParity(pages), [
    'en/guides/bad-issue.md: translation_pending needs translation_issue, a link to a GitHub issue of mlenarciak/openfatture',
    'en/guides/no-issue.md: translation_pending needs translation_issue, a link to a GitHub issue of mlenarciak/openfatture',
    'it/guides/only-it.md: no en/guides/only-it counterpart; translate it or mark it translation_pending: true with a translation_issue',
    'it/guides/stray-issue.md: translation_issue without translation_pending: true',
  ]);
});

test('build parity catches a generated page that exists in one locale only', () => {
  const dist = tree({ 'it/index.html': '', 'en/index.html': '', 'it/reference/codes/natura/index.html': '' });
  assert.deepEqual(checkBuildParity(dist), ['dist/it/reference/codes/natura/index.html: the build has no dist/en/reference/codes/natura/index.html']);
});

test('links resolve the way CloudFront serves the docs, fragments included, and never leave the docs', () => {
  assert.equal(docsFile('/docs/it/'), 'it/index.html');
  assert.equal(docsFile('/docs/it/guides/x'), 'it/guides/x/index.html');
  assert.equal(docsFile('/docs/_astro/a.js'), '_astro/a.js');
  assert.equal(docsFile('/guida.html'), undefined);
  const dist = tree({
    'it/index.html': '<a href="/docs/it/guides/x/#step-2">ok</a><a href="guides/x">relative</a><a href="https://openfatture.com/docs/en/">canonical</a>'
      + '<link rel="stylesheet" href="/docs/_astro/a.css"><a href="https://www.agenziaentrate.gov.it/x">external</a><a href="/">app</a><a href="#top">self</a><a href="/docs/">root</a><h1 id="top">x</h1>',
    'it/guides/x/index.html': '<h2 id="step-2">Step</h2><a href="/docs/it/guides/missing/">broken</a><a href="../../#nowhere">anchor</a><a href="/guida.html">legacy</a><a href="/docs/en/guides/x/?a=1&amp;b=2#step-2">en</a>',
    'en/index.html': '', 'en/guides/x/index.html': '<h2 id="step-2">Step</h2>', '_astro/a.css': '',
    'llms.txt': '- [Guide](https://openfatture.com/docs/it/guides/x/)\n- [Gone](https://openfatture.com/docs/it/gone/)\n',
  });
  assert.deepEqual(checkLinks(dist), [
    'it/guides/x/index.html: broken link /docs/it/guides/missing/',
    'it/guides/x/index.html: missing anchor #nowhere in ../../#nowhere',
    'it/guides/x/index.html: /guida.html leaves the docs (only / may)',
    'llms.txt: broken link https://openfatture.com/docs/it/gone/',
  ]);
});

test('code-list status follows the same gates as isCodeIssuable, in words that do not depend on the build date', async () => {
  const { codeLists } = await import('../../packages/domain/src/codes/index.js');
  const { entryNotes, entryStatus, longDate } = await import('../../apps/docs/src/code-lists.js');
  const code = (list: keyof typeof codeLists, value: string) => codeLists[list].entries.find(entry => entry.code === value)!;
  assert.deepEqual(entryStatus('it', code('regime_fiscale', 'RF21')), ['Accettato dallo SdI dall’11 gennaio 2027', 'Solo enti del Terzo settore, su scelta esplicita', 'Richiede la XSD 1.2.4']);
  assert.deepEqual(entryStatus('en', code('regime_fiscale', 'RF21')), ['Accepted by SdI from 11 January 2027', 'Third-sector entities only, by explicit choice', 'Requires XSD 1.2.4']);
  assert.deepEqual(entryStatus('it', code('regime_fiscale', 'RF19')), ['In uso']);
  assert.deepEqual(entryStatus('it', code('natura', 'N2')), ['Non più emettibile dal 1° gennaio 2021']);
  assert.deepEqual(entryStatus('en', code('natura', 'N2')), ['No longer issuable since 1 January 2021']);
  assert.ok(!entryNotes('it', code('natura', 'N2')).join(' ').startsWith('Non più emettibile'), 'the notes do not repeat the status');
  // Every gated code of every list is labelled by its gates, never as simply in use.
  for (const list of Object.values(codeLists)) {
    for (const entry of list.entries) {
      const gated = entry.status !== 'active' || entry.available_from || entry.restricted_to || entry.xsd_version_added;
      assert.equal(entryStatus('en', entry).includes('In use'), !gated, `${list.id} ${entry.code}`);
    }
  }
  assert.equal(longDate('it', '2027-01-08'), '8 gennaio 2027');
});

test('docs Markdown rules: hreflang across locales, private repository links unlinked, tables named by their headers', async () => {
  const { linkAction, pageLocale, tableHeaders, tableLabel } = await import('../../apps/docs/src/docs-markdown.js');
  assert.equal(pageLocale(new URL('file:///repo/apps/docs/src/content/docs/it/guides/x.md')), 'it');
  assert.equal(pageLocale(undefined), undefined);
  assert.deepEqual(linkAction('/docs/en/guides/x/', 'it', false), { hreflang: 'en' });
  assert.equal(linkAction('/docs/it/guides/x/', 'it', false), undefined);
  assert.deepEqual(linkAction('https://github.com/mlenarciak/openfatture/issues/11', 'en', false), { unlink: true });
  assert.deepEqual(linkAction('https://github.com/mlenarciak/openfatture#readme', 'en', false), { unlink: true });
  assert.equal(linkAction('https://github.com/mlenarciak/openfatture/issues/11', 'en', true), undefined);
  assert.equal(linkAction('https://github.com/mlenarciak/openfatture-other', 'en', false), undefined);
  const cell = (tagName: string, value: string) => ({ type: 'element', tagName, properties: {}, children: [{ type: 'text', value }] });
  const table = { type: 'element', tagName: 'table', children: [{ type: 'element', tagName: 'thead', children: [{ type: 'element', tagName: 'tr', children: [cell('th', 'Route'), cell('th', 'What happens')] }] }] };
  const headers = tableHeaders(table, node => (node.children ?? []).map(child => (child as { value?: string }).value ?? '').join(''));
  assert.equal(tableLabel('en', headers), 'Table: Route, What happens');
  assert.equal(tableLabel('it', []), 'Tabella');
});

test('fiscal pages need last_reviewed and sources, and agree with their translation', () => {
  const content = tree({
    'it/guides/ok.md': frontmatter('fiscal: true\nlast_reviewed: 2026-11-12\nsources:\n  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/\n'),
    'en/guides/ok.md': frontmatter('fiscal: true\nlast_reviewed: 2026-11-12\nsources:\n  - "https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop"\n'),
    'it/guides/bare.md': frontmatter('fiscal: true\n'), 'en/guides/bare.md': frontmatter('fiscal: true\nlast_reviewed: 12/11/2026\nsources:\n  - http://example.invalid/\n'),
    'it/guides/mixed.md': frontmatter('fiscal: true\nlast_reviewed: 2026-11-12\nsources:\n  - https://example.invalid/\n'), 'en/guides/mixed.md': frontmatter(),
  });
  assert.deepEqual(checkFiscal(readPages(content).pages), [
    'en/guides/bare.md: a fiscal page needs last_reviewed: YYYY-MM-DD, the day its content was checked against its sources',
    'en/guides/bare.md: source http://example.invalid/ is not an https URL',
    'en/guides/mixed.md: fiscal differs from it/guides/mixed; a page and its translation are both fiscal or neither',
    'it/guides/bare.md: a fiscal page needs last_reviewed: YYYY-MM-DD, the day its content was checked against its sources',
    'it/guides/bare.md: a fiscal page needs sources, a list of the official URLs it was checked against',
  ]);
  assert.deepEqual(listField('sources:\n  - a\n  - b\nnext: 1', 'sources'), ['a', 'b']);
});
