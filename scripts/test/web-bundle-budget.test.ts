import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { evaluate, measure, measureFirstLoad } from '../web-bundle-budget.js';

const gz = (text: string) => gzipSync(text, { level: 9 }).length;
function assets(files: Record<string, string>) {
  const directory = mkdtempSync(path.join(tmpdir(), 'web-budget-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(directory, name), content);
  return directory;
}
const LOCALES = '^(it|en)-[A-Za-z0-9_-]+\\.js$';

test('counts every JS and CSS file, and the message catalogues once at the largest (PR-16)', () => {
  const files = { 'index-a1.js': 'x'.repeat(5000) + Math.random(), 'index-a1.css': 'body{}', 'it-b2.js': 'export default {"a":"uno due tre"}', 'en-c3.js': 'export default {"a":"one two three four five"}', 'logo.svg': '<svg/>' };
  const sizes = measure(assets(files), LOCALES);
  assert.equal(sizes.css, gz(files['index-a1.css']));
  assert.equal(sizes.js, gz(files['index-a1.js']) + Math.max(gz(files['it-b2.js']), gz(files['en-c3.js'])));
  assert.equal(sizes.assets.length, 4, 'images are not counted');
  assert.equal(measure(assets(files)).js, gz(files['index-a1.js']) + gz(files['it-b2.js']) + gz(files['en-c3.js']), 'without a pattern every file counts');
});

test('fails above the allowed increase over the baseline', () => {
  const budget = { baseline: { ref: 'main', jsGzipBytes: 1000, cssGzipBytes: 200 }, maxIncreaseBytes: 100 };
  assert.deepEqual(evaluate({ js: 1050, css: 250, total: 1300, assets: [] }, budget), { ok: true, increase: 100, limit: 100 });
  assert.equal(evaluate({ js: 1051, css: 250, total: 1301, assets: [] }, budget).ok, false);
});

test('measures the first load: the assets index.html references plus the default catalogue', () => {
  const files = { 'index-a1.js': 'x'.repeat(4000) + Math.random(), 'index-a1.css': 'body{color:red}', 'workspace-b2.js': 'y'.repeat(3000) + Math.random(), 'it-c3.js': 'export default {"a":"uno"}', 'en-d4.js': 'export default {"a":"one"}' };
  const dist = mkdtempSync(path.join(tmpdir(), 'web-budget-dist-'));
  const directory = path.join(dist, 'assets');
  mkdirSync(directory);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(directory, name), content);
  writeFileSync(path.join(dist, 'index.html'), `<script type="module" crossorigin src="/assets/index-a1.js"></script>\n<link rel="stylesheet" crossorigin href="/assets/index-a1.css">`);
  const sizes = measure(directory, LOCALES);
  assert.equal(measureFirstLoad(dist, sizes, '^it-'), gz(files['index-a1.js']) + gz(files['index-a1.css']) + gz(files['it-c3.js']));
});

test('fails when the first load grows past the limit even if one visitor\'s total does not', () => {
  const budget = { baseline: { ref: 'main', jsGzipBytes: 1000, cssGzipBytes: 200, firstLoadGzipBytes: 500 }, maxIncreaseBytes: 100 };
  assert.deepEqual(evaluate({ js: 1000, css: 200, total: 1200, assets: [], firstLoad: 600 }, budget), { ok: true, increase: 0, limit: 100, firstLoadIncrease: 100 });
  assert.equal(evaluate({ js: 1000, css: 200, total: 1200, assets: [], firstLoad: 601 }, budget).ok, false);
});

test('counts both public and signed-in chunks per language and only public Italian on the landing page', () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'entry-parts-'));
  const directory = path.join(dist, 'assets');
  mkdirSync(directory);
  const files = {
    'index-a.js': 'init', 'site-b.css': 'body{}', 'it-entry-c.js': 'benvenuto',
    'it-workspace-d.js': 'identificazione in corso', 'en-entry-e.js': 'welcome to the Italian workspace',
    'en-workspace-f.js': 'verify',
  };
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(directory, file), content);
  writeFileSync(path.join(dist, 'index.html'), '<script type="module" src="/assets/index-a.js"></script><link href="/assets/site-b.css">');
  const sizes = measure(directory, LOCALES);
  assert.equal(sizes.js, gz('init') + Math.max(gz('benvenuto') + gz('identificazione in corso'), gz('welcome to the Italian workspace') + gz('verify')));
  assert.equal(sizes.css, gz('body{}'));
  assert.equal(measureFirstLoad(dist, sizes, '^it-entry-'), gz('init') + gz('body{}') + gz('benvenuto'));
  assert.throws(() => measureFirstLoad(dist, sizes, '^missing-'), /Public locale chunk missing/);
});
