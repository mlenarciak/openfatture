import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CLOUDFRONT_CSP_MAX_LENGTH } from '../../infra/src/docs-site.js';
import { buildDocsCsp, scanHtml, scriptHash } from '../docs-csp.js';
import { checkBuildParity, checkLinks, checkParity, docsFile, readPages } from '../docs-site-check.js';

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-site-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('docs-csp hashes exactly the bytes of each executed inline script', () => {
  const theme = "\n\t(() => { document.documentElement.dataset.theme = 'dark'; })();\n";
  const html = `<!doctype html><head><script>${theme}</script><script type="module">import "/docs/x.js"</script>`
    + '<script type="module" src="/docs/_astro/page.js"></script><script type="application/ld+json">{"@type":"WebSite"}</script>'
    + `<SCRIPT aria-hidden="true">${theme}</SCRIPT></head><body><a href="/docs/it/" title="say onclick=x">ok</a><!-- <b onclick="x"> --></body>`;
  const { hashes, problems } = scanHtml(html);
  const expected = `'sha256-${createHash('sha256').update(theme).digest('base64')}'`;
  assert.deepEqual(hashes, [expected, scriptHash('import "/docs/x.js"'), expected], 'external and JSON data blocks are not hashed');
  assert.notEqual(scriptHash(theme), scriptHash(theme.trim()), 'whitespace is part of the hash');
  assert.deepEqual(problems, [], 'handler-like text inside attribute values and comments is not a handler');
});

test('docs-csp refuses what a hash cannot allow: inline handlers and javascript: URLs', () => {
  const { problems } = scanHtml('<button onclick="go()">x</button><a href="javascript:void(0)">y</a><img src=x.png onerror=alert(1)>');
  assert.equal(problems.length, 3);
  assert.match(problems[0]!, /inline event handler onclick/);
  assert.match(problems[1]!, /javascript: URL/);
  assert.match(problems[2]!, /inline event handler onerror/);
});

test('docs-csp writes one hash per distinct script across pages and fails over the CloudFront limit', () => {
  const page = (body: string) => `<html><script>${body}</script></html>`;
  const { record, problems } = buildDocsCsp(tree({ 'it/index.html': page('a()'), 'en/index.html': page('a()'), 'it/guides/x/index.html': page('b()') }));
  assert.deepEqual(problems, []);
  assert.equal(record!.htmlFiles, 3);
  assert.deepEqual(record!.scriptHashes, [scriptHash('a()'), scriptHash('b()')].sort());
  assert.match(record!.contentSecurityPolicy, /^default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-/);
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`it/p${index}/index.html`, page(`s${index}()`)]));
  const over = buildDocsCsp(tree(many));
  assert.equal(over.record, undefined);
  assert.match(over.problems[0]!, new RegExp(`with 40 script hashes, over CloudFront's ${CLOUDFRONT_CSP_MAX_LENGTH}`));
  assert.match(buildDocsCsp(tree({ 'readme.txt': 'x' })).problems[0]!, /no HTML files/);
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
