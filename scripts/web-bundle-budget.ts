/**
 * npm run web:budget [-- --record <ref>]
 *
 * The web bundle-size budget (plan §8.2 PR-16, "≤ +15 KB gzip"), in gzip bytes against the baseline in
 * apps/web/bundle-budget.json. Two measures are gated, each at most `maxIncreaseBytes` (15 KiB) above main:
 *
 * - **One visitor's download**: every JavaScript and CSS asset of apps/web/dist, except that the message catalogues
 *   (`localeChunks`) are grouped by capture 1 and counted at the largest language total. A visitor loads the other only if
 *   they switch. Lazy chunks of screens a visitor never opens still count, so the measure does not reward splitting.
 * - **First load**: what the browser fetches before the first render, i.e. the assets `index.html` references
 *   (entry script, module preloads, stylesheets) plus the public part of the default (Italian) catalogue.
 *
 * Every file together (both catalogues) is printed too, and not gated: no visitor downloads both languages unless they
 * switch. Which measure the plan's "15 KB" means is recorded in bundle-budget.json (`measure`).
 * `--record` rewrites the baseline from the current build; a PR that does so says why.
 *
 * Sizes are gzip level 9 of each file, so they do not depend on the CDN's compression settings.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export interface AssetSize { file: string; bytes: number; gzipBytes: number }
export interface BundleSizes { js: number; css: number; total: number; assets: AssetSize[]; firstLoad?: number }
export interface Budget {
  baseline: { ref: string; jsGzipBytes: number; cssGzipBytes: number; firstLoadGzipBytes?: number };
  release?: { ref: string; jsGzipBytes: number; cssGzipBytes: number; firstLoadGzipBytes: number };
  maxIncreaseBytes: number; localeChunks?: string; defaultLocaleChunk?: string;
}

export function measure(assetsDirectory: string, localeChunks?: string): BundleSizes {
  const assets = readdirSync(assetsDirectory).filter(file => /\.(js|css)$/.test(file)).sort().map(file => {
    const content = readFileSync(path.join(assetsDirectory, file));
    return { file, bytes: content.length, gzipBytes: gzipSync(content, { level: 9 }).length };
  });
  const locale = localeChunks ? new RegExp(localeChunks) : undefined;
  const isLocale = (asset: AssetSize) => locale?.test(asset.file) ?? false;
  // Include all chunks for the same language, including any workspace-only messages.
  const totals = new Map<string, number>();
  for (const asset of assets) {
    const match = locale?.exec(asset.file);
    if (!match) continue;
    const language = match[1] ?? asset.file;
    totals.set(language, (totals.get(language) ?? 0) + asset.gzipBytes);
  }
  const largestLocale = Math.max(0, ...totals.values());
  const sum = (pattern: RegExp) => assets.filter(asset => pattern.test(asset.file) && !isLocale(asset)).reduce((total, asset) => total + asset.gzipBytes, 0);
  const js = sum(/\.js$/) + largestLocale; const css = sum(/\.css$/);
  return { js, css, total: js + css, assets };
}

/** Gzip bytes of HTML entry assets and the public messages requested on a first visit. */
export function measureFirstLoad(distDirectory: string, sizes: BundleSizes, defaultLocaleChunk?: string): number {
  const html = readFileSync(path.join(distDirectory, 'index.html'), 'utf8');
  const referenced = new Set([...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\/assets\/([^"]+\.(?:js|css))"/g)].map(match => match[1]));
  const locale = defaultLocaleChunk ? new RegExp(defaultLocaleChunk) : undefined;
  if (locale && !sizes.assets.some(asset => locale.test(asset.file))) throw new Error('Public locale chunk missing from the first load');
  return sizes.assets.filter(asset => referenced.has(asset.file) || (locale?.test(asset.file) ?? false)).reduce((total, asset) => total + asset.gzipBytes, 0);
}

export function evaluate(sizes: BundleSizes, budget: Budget): { ok: boolean; increase: number; limit: number; firstLoadIncrease?: number } {
  const baseline = budget.baseline.jsGzipBytes + budget.baseline.cssGzipBytes;
  const increase = sizes.total - baseline;
  const firstLoadIncrease = sizes.firstLoad !== undefined && budget.baseline.firstLoadGzipBytes !== undefined ? sizes.firstLoad - budget.baseline.firstLoadGzipBytes : undefined;
  const ok = increase <= budget.maxIncreaseBytes && (firstLoadIncrease === undefined || firstLoadIncrease <= budget.maxIncreaseBytes);
  return { ok, increase, limit: budget.maxIncreaseBytes, ...(firstLoadIncrease === undefined ? {} : { firstLoadIncrease }) };
}

const kib = (bytes: number) => `${(bytes / 1024).toFixed(2)} KiB`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const budgetFile = path.join(root, 'apps/web/bundle-budget.json');
  const budget = JSON.parse(readFileSync(budgetFile, 'utf8')) as Budget;
  const dist = path.join(root, 'apps/web/dist');
  let sizes: BundleSizes;
  try { sizes = measure(path.join(dist, 'assets'), budget.localeChunks); sizes.firstLoad = measureFirstLoad(dist, sizes, budget.defaultLocaleChunk); }
  catch (error) { console.error('web:budget: build or public messages missing. Rebuild @openfatture/web.', error); process.exit(1); }
  for (const asset of sizes.assets) console.log(`${asset.file.padEnd(40)} ${kib(asset.gzipBytes).padStart(12)} gzip`);
  const allFiles = sizes.assets.reduce((total, asset) => total + asset.gzipBytes, 0);
  const allBaseline = budget.baseline.jsGzipBytes + budget.baseline.cssGzipBytes;
  const signed = (bytes: number) => `${bytes >= 0 ? '+' : ''}${kib(bytes)}`;
  console.log(`One visitor: JS ${kib(sizes.js)} · CSS ${kib(sizes.css)} · total ${kib(sizes.total)} gzip (one message catalogue counted)`);
  console.log(`First load: ${kib(sizes.firstLoad)} gzip (index.html assets and public Italian messages)`);
  console.log(`Every file, both catalogues (reported, not gated): ${kib(allFiles)} gzip, ${allFiles >= allBaseline ? '+' : ''}${kib(allFiles - allBaseline)}`);
  // Preserve the deployed reference even when a reviewed group of PRs records its own baseline.
  if (budget.release) {
    const delta = evaluate(sizes, { ...budget, baseline: budget.release });
    console.log(`Since ${budget.release.ref}: one visitor ${signed(delta.increase)}, first load ${signed(delta.firstLoadIncrease!)}`);
  }
  if (process.argv.includes('--record')) {
    const ref = process.argv[process.argv.indexOf('--record') + 1] ?? budget.baseline.ref;
    writeFileSync(budgetFile, `${JSON.stringify({ ...budget, baseline: { ref, jsGzipBytes: sizes.js, cssGzipBytes: sizes.css, firstLoadGzipBytes: sizes.firstLoad } }, null, 2)}\n`);
    console.log(`web:budget: baseline recorded (${ref})`);
  } else {
    const result = evaluate(sizes, budget);
    const line = `one visitor ${signed(result.increase)}${result.firstLoadIncrease === undefined ? '' : `, first load ${signed(result.firstLoadIncrease)}`} against the baseline ${budget.baseline.ref} (limit +${kib(result.limit)} each)`;
    if (result.ok) console.log(`web:budget: OK, ${line}`);
    else { console.error(`web:budget: over budget, ${line}`); process.exitCode = 1; }
  }
}
