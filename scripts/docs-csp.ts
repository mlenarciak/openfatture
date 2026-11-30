/**
 * npm run build -w @openfatture/docs (after `astro build`), or: tsx scripts/docs-csp.ts [--dist <dir>] [--out <file>]
 *
 * Hashes every inline <script> of the docs build and writes apps/docs/docs-csp.json, from which the CDK app builds
 * the `/docs/*` response-headers policy (infra/src/docs-site.ts, ARCH-07). Fails when the build has something a hash
 * cannot allow (inline event handlers, javascript: URLs) or when the header would exceed CloudFront's limit.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CLOUDFRONT_CSP_MAX_LENGTH, docsContentSecurityPolicy, type DocsCspRecord } from '../infra/src/docs-site.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DOCS_DIST = path.join(root, 'apps/docs/dist');
export const DOCS_CSP_FILE = path.join(root, 'apps/docs/docs-csp.json');

/** Script types the browser executes, so CSP applies (HTML "data blocks" such as application/json do not run). */
const EXECUTED_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'importmap', 'speculationrules']);

const attribute = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=\\s|$)`, 'i').exec(attrs);

export const scriptHash = (body: string) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;

/** The hashes of a page's inline scripts, and what a hash-only CSP would block. */
export function scanHtml(html: string): { hashes: string[]; problems: string[] } {
  const hashes: string[] = [];
  const problems: string[] = [];
  // A script element is raw text: its content ends at the first `</script`, and CSP hashes exactly those characters.
  for (const [, attrs = '', body = ''] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (attribute(attrs, 'src')) continue;
    const typeMatch = attribute(attrs, 'type');
    const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase().split(';')[0]!;
    if (EXECUTED_TYPES.has(type)) hashes.push(scriptHash(body));
  }
  const tags = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '<script>').replace(/<!--[\s\S]*?-->/g, '');
  for (const [tag] of tags.matchAll(/<[a-z][^\s/>]*(?:\s[^>]*)?>/gi)) {
    const names = tag.replace(/"[^"]*"|'[^']*'/g, '""');
    const handler = /\s(on[a-z]+)\s*=/i.exec(names);
    if (handler) problems.push(`inline event handler ${handler[1]} in ${tag.slice(0, 80)}: a script hash cannot allow it`);
    if (/\s(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i.test(tag)) problems.push(`javascript: URL in ${tag.slice(0, 80)}: a script hash cannot allow it`);
  }
  return { hashes, problems };
}

function htmlFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.html'))
    .map(entry => path.join(entry.parentPath, entry.name))
    .sort();
}

/** Scans a docs build and returns the CSP record, or the problems that make one impossible. */
export function buildDocsCsp(dist: string): { record?: DocsCspRecord; problems: string[] } {
  const files = htmlFiles(dist);
  if (files.length === 0) return { problems: [`no HTML files in ${dist}: run astro build first`] };
  const hashes = new Set<string>();
  const problems: string[] = [];
  for (const file of files) {
    const scan = scanHtml(readFileSync(file, 'utf8'));
    scan.hashes.forEach(hash => hashes.add(hash));
    problems.push(...scan.problems.map(problem => `${path.relative(dist, file)}: ${problem}`));
  }
  const scriptHashes = [...hashes].sort();
  const contentSecurityPolicy = docsContentSecurityPolicy(scriptHashes);
  if (contentSecurityPolicy.length > CLOUDFRONT_CSP_MAX_LENGTH) {
    problems.push(`the docs CSP would be ${contentSecurityPolicy.length} characters with ${scriptHashes.length} script hashes, over CloudFront's ${CLOUDFRONT_CSP_MAX_LENGTH}: move inline scripts into files, or see the subdomain fallback in apps/docs/README.md`);
  }
  return problems.length ? { problems } : { record: { contentSecurityPolicy, scriptHashes, htmlFiles: files.length }, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { dist: { type: 'string' }, out: { type: 'string' } } });
  const dist = path.resolve(values.dist ?? DOCS_DIST);
  const out = path.resolve(values.out ?? DOCS_CSP_FILE);
  const { record, problems } = buildDocsCsp(dist);
  if (!record) {
    for (const problem of problems) console.error(`docs-csp: ${problem}`);
    process.exitCode = 1;
  } else {
    writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`docs-csp: ${record.scriptHashes.length} inline script hashes from ${record.htmlFiles} pages; CSP ${record.contentSecurityPolicy.length}/${CLOUDFRONT_CSP_MAX_LENGTH} characters → ${path.relative(root, out)}`);
  }
}
