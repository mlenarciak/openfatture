import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { evaluate, measure } from '../web-bundle-budget.js';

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
