/**
 * npm run docs:site — the docs site gates (plan §6, PR-12), run in CI after the build:
 *   1. parity: every page under apps/docs/src/content/docs/<locale>/ has a counterpart at the same path in the other
 *      locale, or carries `translation_pending: true` and a `translation_issue` GitHub issue link; generated pages
 *      (the code lists) must exist in both locales of the build;
 *   1b. fiscal pages (`fiscal: true`, plan §6) carry `last_reviewed` (YYYY-MM-DD) and `sources` (a list of https
 *      URLs), and a page and its counterpart agree on being fiscal;
 *   2. links: every internal href and src of the built HTML, and every link of llms.txt, resolves to a built file,
 *      with its #fragment, the way CloudFront serves the docs (directories map to index.html).
 * External URLs are never fetched, so the check is deterministic and needs no network.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DOCS_LOCALES = ['it', 'en'] as const;
export const DOCS_CONTENT = path.join(root, 'apps/docs/src/content/docs');
export const DOCS_DIST = path.join(root, 'apps/docs/dist');
const SITE = 'https://openfatture.com';
const ISSUE_URL = /^https:\/\/github\.com\/mlenarciak\/openfatture\/issues\/\d+$/;
/** Absolute paths outside /docs/ that docs pages may link to: the app itself. */
const APP_PATHS = new Set(['/']);

export interface DocsPage {
  /** Path inside its locale, without the extension: `guides/self-hosting-and-sdi`, `index`. */
  slug: string;
  locale: string;
  file: string;
  frontmatter: string;
}

const PAGE = /\.(md|mdx)$/;

function walk(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .sort();
}

/** Reads the content pages; a page outside a locale directory is a problem (every page belongs to a locale). */
export function readPages(content: string): { pages: DocsPage[]; problems: string[] } {
  const pages: DocsPage[] = [];
  const problems: string[] = [];
  for (const file of walk(content).filter(file => PAGE.test(file))) {
    const relative = path.relative(content, file).split(path.sep).join('/');
    const [locale, ...rest] = relative.split('/');
    if (!rest.length || !(DOCS_LOCALES as readonly string[]).includes(locale!)) {
      problems.push(`${relative}: every page belongs under ${DOCS_LOCALES.map(code => `${code}/`).join(' or ')}`);
      continue;
    }
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
    pages.push({ slug: rest.join('/').replace(PAGE, ''), locale: locale!, file: relative, frontmatter });
  }
  return { pages, problems };
}

const field = (frontmatter: string, name: string) => new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(frontmatter)?.[1]?.replace(/^(['"])(.*)\1$/, '$2');

/** Check 1, sources: a counterpart in every other locale, or a pending translation with its issue. */
export function checkParity(pages: DocsPage[]): string[] {
  const problems: string[] = [];
  const present = new Set(pages.map(page => `${page.locale}/${page.slug}`));
  for (const page of pages) {
    const pending = field(page.frontmatter, 'translation_pending') === 'true';
    const issue = field(page.frontmatter, 'translation_issue');
    if (pending && !(issue && ISSUE_URL.test(issue))) problems.push(`${page.file}: translation_pending needs translation_issue, a link to a GitHub issue of mlenarciak/openfatture`);
    if (!pending && issue) problems.push(`${page.file}: translation_issue without translation_pending: true`);
    for (const other of DOCS_LOCALES.filter(code => code !== page.locale)) {
      if (!present.has(`${other}/${page.slug}`) && !pending) problems.push(`${page.file}: no ${other}/${page.slug} counterpart; translate it or mark it translation_pending: true with a translation_issue`);
    }
  }
  return problems;
}

/** The items of a block list in the frontmatter (`name:` followed by `  - item` lines). */
export function listField(frontmatter: string, name: string): string[] | undefined {
  const lines = frontmatter.split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^${name}:[ \\t]*$`).test(line));
  if (start === -1) return undefined;
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^[ \t]+-[ \t]+(.+?)[ \t]*$/.exec(line);
    if (!item) break;
    items.push(item[1]!.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return items;
}

/** Check 1b: a fiscal page says when it was last checked and against what (plan §6). */
export function checkFiscal(pages: DocsPage[]): string[] {
  const problems: string[] = [];
  const fiscal = new Map(pages.map(page => [`${page.locale}/${page.slug}`, field(page.frontmatter, 'fiscal') === 'true']));
  for (const page of pages) {
    if (fiscal.get(`${page.locale}/${page.slug}`)) {
      const reviewed = field(page.frontmatter, 'last_reviewed');
      if (!reviewed || !/^\d{4}-\d{2}-\d{2}$/.test(reviewed) || Number.isNaN(Date.parse(reviewed))) problems.push(`${page.file}: a fiscal page needs last_reviewed: YYYY-MM-DD, the day its content was checked against its sources`);
      const sources = listField(page.frontmatter, 'sources') ?? [];
      if (sources.length === 0) problems.push(`${page.file}: a fiscal page needs sources, a list of the official URLs it was checked against`);
      for (const source of sources) if (!/^https:\/\/\S+$/.test(source)) problems.push(`${page.file}: source ${source} is not an https URL`);
    }
    for (const other of DOCS_LOCALES.filter(code => code !== page.locale)) {
      const counterpart = fiscal.get(`${other}/${page.slug}`);
      if (counterpart !== undefined && counterpart !== fiscal.get(`${page.locale}/${page.slug}`) && page.locale < other) problems.push(`${page.file}: fiscal differs from ${other}/${page.slug}; a page and its translation are both fiscal or neither`);
    }
  }
  return problems;
}

/** Check 1, build: every built page of one locale exists in the other (this covers generated routes too). */
export function checkBuildParity(dist: string): string[] {
  const pages = (locale: string) => new Set(walk(path.join(dist, locale)).filter(file => file.endsWith('.html')).map(file => path.relative(path.join(dist, locale), file).split(path.sep).join('/')));
  const built = Object.fromEntries(DOCS_LOCALES.map(locale => [locale, pages(locale)]));
  const problems: string[] = [];
  for (const locale of DOCS_LOCALES) {
    for (const other of DOCS_LOCALES.filter(code => code !== locale)) {
      for (const page of built[locale]!) if (!built[other]!.has(page)) problems.push(`dist/${locale}/${page}: the build has no dist/${other}/${page}`);
    }
  }
  return problems;
}

const decodeEntities = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The built file CloudFront serves for a /docs/ URL path (infra/src/spa-router.ts), relative to the dist. */
export function docsFile(urlPath: string): string | undefined {
  if (!urlPath.startsWith('/docs/')) return undefined;
  const inside = decode(urlPath.slice('/docs/'.length));
  if (inside === '' || inside.endsWith('/')) return `${inside}index.html`;
  return inside.split('/').pop()!.includes('.') ? inside : `${inside}/index.html`;
}

/** The ids a page exposes as fragment targets. */
export function anchors(html: string): Set<string> {
  return new Set([...html.matchAll(/\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(match => decodeEntities(match[1] ?? match[2] ?? '')));
}

/** Internal link targets of a built page: href and src of every element, entity-decoded. */
export function pageLinks(html: string): string[] {
  const links: string[] = [];
  for (const [tag] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<[a-z][^\s/>]*\s[^>]*>/gi)) {
    for (const match of tag.matchAll(/\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) links.push(decodeEntities(match[1] ?? match[2] ?? match[3] ?? ''));
  }
  return links;
}

/** Check 2: resolves every link of the build. `page` is the URL path of the page the links come from. */
export function checkLinks(dist: string): string[] {
  const problems: string[] = [];
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (file: string) => {
    if (!anchorCache.has(file)) anchorCache.set(file, anchors(readFileSync(path.join(dist, file), 'utf8')));
    return anchorCache.get(file)!;
  };
  const resolve = (source: string, pageUrl: string, link: string) => {
    if (link === '' || /^(?:mailto|tel|data|javascript):/i.test(link)) return;
    let url: URL;
    try {
      url = new URL(link, `${SITE}${pageUrl}`);
    } catch {
      problems.push(`${source}: malformed link ${link}`);
      return;
    }
    if (url.origin !== SITE) return; // external: never fetched
    if (!url.pathname.startsWith('/docs/') && url.pathname !== '/docs') {
      if (!APP_PATHS.has(url.pathname)) problems.push(`${source}: ${link} leaves the docs (only ${[...APP_PATHS].join(', ')} may)`);
      return;
    }
    const file = docsFile(url.pathname === '/docs' ? '/docs/' : url.pathname)!;
    if (file === 'index.html') return; // /docs/ redirects to a locale at the edge
    if (!existsSync(path.join(dist, file)) || !statSync(path.join(dist, file)).isFile()) {
      problems.push(`${source}: broken link ${link}`);
      return;
    }
    const fragment = decode(url.hash.slice(1));
    if (fragment && file.endsWith('.html') && !anchorsOf(file).has(fragment)) problems.push(`${source}: missing anchor #${fragment} in ${link}`);
  };
  for (const file of walk(dist)) {
    const relative = path.relative(dist, file).split(path.sep).join('/');
    const pageUrl = `/docs/${relative.replace(/(^|\/)index\.html$/, '$1')}`;
    if (relative.endsWith('.html')) {
      for (const link of pageLinks(readFileSync(file, 'utf8'))) resolve(relative, pageUrl, link);
    } else if (relative === 'llms.txt') {
      for (const [, link] of readFileSync(file, 'utf8').matchAll(/\]\((\S+?)\)/g)) resolve(relative, pageUrl, link!);
    }
  }
  return problems;
}

function main(): number {
  const { pages, problems } = readPages(DOCS_CONTENT);
  problems.push(...checkParity(pages), ...checkFiscal(pages));
  if (!existsSync(path.join(DOCS_DIST, 'it', 'index.html'))) {
    problems.push(`${path.relative(root, DOCS_DIST)}: no docs build; run npm run build -w @openfatture/docs first`);
  } else {
    problems.push(...checkBuildParity(DOCS_DIST), ...checkLinks(DOCS_DIST));
  }
  for (const problem of problems) process.stdout.write(`${problem}\n`);
  const pending = pages.filter(page => field(page.frontmatter, 'translation_pending') === 'true').map(page => page.file);
  const fiscal = pages.filter(page => field(page.frontmatter, 'fiscal') === 'true').length;
  process.stdout.write(`docs:site: ${pages.length} pages in ${DOCS_LOCALES.join(', ')}; ${fiscal} fiscal; ${pending.length} translation(s) pending${pending.length ? ` (${pending.join(', ')})` : ''}; ${problems.length} problem(s).\n`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
