/**
 * npm run web:budget [-- --record <ref>]
 *
 * The web bundle-size budget (plan §8.2 PR-16): what one visitor can download, in gzip bytes, compared with the
 * baseline in apps/web/bundle-budget.json. Fails when it grows by more than `maxIncreaseBytes` (15 KiB).
 *
 * "What one visitor can download" is every JavaScript and CSS asset of apps/web/dist, except that the message
 * catalogues (`localeChunks`) count once, at the size of the largest: a visitor loads one language, and the
 * other only if they switch. Lazy chunks of screens a visitor never opens still count, so the measure does not
 * reward splitting. `--record` rewrites the baseline from the current build; a PR that does so says why.
 *
 * Sizes are gzip level 9 of each file, so they do not depend on the CDN's compression settings.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export interface AssetSize { file: string; bytes: number; gzipBytes: number }
export interface BundleSizes { js: number; css: number; total: number; assets: AssetSize[] }
export interface Budget { baseline: { ref: string; jsGzipBytes: number; cssGzipBytes: number }; maxIncreaseBytes: number; localeChunks?: string }

export function measure(assetsDirectory: string, localeChunks?: string): BundleSizes {
  const assets = readdirSync(assetsDirectory).filter(file => /\.(js|css)$/.test(file)).sort().map(file => {
    const content = readFileSync(path.join(assetsDirectory, file));
    return { file, bytes: content.length, gzipBytes: gzipSync(content, { level: 9 }).length };
  });
  const locale = localeChunks ? new RegExp(localeChunks) : undefined;
  const isLocale = (asset: AssetSize) => locale?.test(asset.file) ?? false;
  const largestLocale = Math.max(0, ...assets.filter(isLocale).map(asset => asset.gzipBytes));
  const sum = (pattern: RegExp) => assets.filter(asset => pattern.test(asset.file) && !isLocale(asset)).reduce((total, asset) => total + asset.gzipBytes, 0);
  const js = sum(/\.js$/) + largestLocale; const css = sum(/\.css$/);
  return { js, css, total: js + css, assets };
}

export function evaluate(sizes: BundleSizes, budget: Budget): { ok: boolean; increase: number; limit: number } {
  const baseline = budget.baseline.jsGzipBytes + budget.baseline.cssGzipBytes;
  const increase = sizes.total - baseline;
  return { ok: increase <= budget.maxIncreaseBytes, increase, limit: budget.maxIncreaseBytes };
}

const kib = (bytes: number) => `${(bytes / 1024).toFixed(2)} KiB`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const budgetFile = path.join(root, 'apps/web/bundle-budget.json');
  const budget = JSON.parse(readFileSync(budgetFile, 'utf8')) as Budget;
  let sizes: BundleSizes;
  try { sizes = measure(path.join(root, 'apps/web/dist/assets'), budget.localeChunks); }
  catch { console.error('web:budget: apps/web/dist/assets is missing; run `npm run build -w @openfatture/web` first'); process.exit(1); }
  for (const asset of sizes.assets) console.log(`${asset.file.padEnd(40)} ${kib(asset.gzipBytes).padStart(12)} gzip`);
  const allFiles = sizes.assets.reduce((total, asset) => total + asset.gzipBytes, 0);
  console.log(`One visitor: JS ${kib(sizes.js)} · CSS ${kib(sizes.css)} · total ${kib(sizes.total)} gzip (one message catalogue counted; all files ${kib(allFiles)})`);
  if (process.argv.includes('--record')) {
    const ref = process.argv[process.argv.indexOf('--record') + 1] ?? budget.baseline.ref;
    writeFileSync(budgetFile, `${JSON.stringify({ ...budget, baseline: { ref, jsGzipBytes: sizes.js, cssGzipBytes: sizes.css } }, null, 2)}\n`);
    console.log(`web:budget: baseline recorded (${ref})`);
  } else {
    const result = evaluate(sizes, budget);
    const line = `${result.increase >= 0 ? '+' : ''}${kib(result.increase)} against the baseline ${budget.baseline.ref} (limit +${kib(result.limit)})`;
    if (result.ok) console.log(`web:budget: OK, ${line}`);
    else { console.error(`web:budget: over budget, ${line}`); process.exitCode = 1; }
  }
}
