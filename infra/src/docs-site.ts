import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The docs site at https://openfatture.com/docs/ (plan §6, ADR-0010, ARCH-07). It shares the web bucket and
 * distribution with the SPA, but has its own behaviours, its own response-headers policy and its own deployment:
 * - the SPA's strict CSP would block Starlight's inline scripts, so `/docs/*` gets a CSP that allows inline scripts
 *   only by SHA-256 hash. The hashes come from a reviewed, committed allowlist (apps/docs/csp-hashes.json), and every
 *   synthesis scans the docs build it deploys: an inline script that the allowlist does not name fails it;
 * - the SPA deployment excludes `docs/*` from its prune, and the docs deployment prunes only below `docs/`.
 */
export const DOCS_PATH_PATTERN = '/docs/*';
/** Hashed bundles and the search index: cached at the edge (and so compressed), invalidated by every docs deploy. */
export const DOCS_ASSET_PATH_PATTERNS = ['/docs/_astro/*', '/docs/pagefind/*'] as const;
/** Key prefix of the docs in the web bucket; the SPA deployment never writes or prunes below it. */
export const DOCS_KEY_PREFIX = 'docs/';
/** The SPA deployment's exclude filter (`aws s3 sync --exclude`, where `*` also matches `/`). */
export const DOCS_PRUNE_EXCLUDE = `${DOCS_KEY_PREFIX}*`;
/** The bilingual not-found page (apps/docs/src/pages/404.astro): the distribution answers a missing key with it. */
export const DOCS_NOT_FOUND_PAGE = '/docs/404.html';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The reviewed list of inline scripts the docs may run (apps/docs/README.md, "The docs CSP"). */
export const DOCS_CSP_ALLOWLIST = path.join(repoRoot, 'apps/docs/csp-hashes.json');

/**
 * CloudFront quota "Maximum length of the Content-Security-Policy header value" (adjustable on request):
 * https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html#limits-custom-headers
 */
export const CLOUDFRONT_CSP_MAX_LENGTH = 1783;

const HASH_SOURCE = /^'sha256-[A-Za-z0-9+/]{43}='$/;

/**
 * The docs CSP. Scripts load only from the site or by hash: no 'unsafe-inline', no 'unsafe-eval'.
 * 'wasm-unsafe-eval' lets the self-hosted Pagefind search compile its WebAssembly index reader; it does not
 * allow JavaScript eval. Styles may be inline (Starlight and Expressive Code use inline styles), connections
 * stay on the site (Pagefind fetches its index), and nothing may frame the docs.
 */
export function docsContentSecurityPolicy(scriptHashes: readonly string[]): string {
  for (const hash of scriptHashes) if (!HASH_SOURCE.test(hash)) throw new Error(`Invalid CSP script hash ${hash}: expected 'sha256-<base64>'`);
  const scripts = ["'self'", "'wasm-unsafe-eval'", ...[...new Set(scriptHashes)].sort()].join(' ');
  return [
    "default-src 'self'", `script-src ${scripts}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
    "connect-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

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

/** One reviewed inline script of the docs build (apps/docs/csp-hashes.json). */
export interface DocsScriptHash {
  /** The CSP source, `'sha256-<base64>'`. */
  hash: string;
  /** What emits the script and what it does, so a reviewer can tell an expected hash from an injected one. */
  source: string;
  /**
   * The build no longer contains it, but the policy keeps it for one more deploy: CloudFormation updates the policy
   * before the new pages are uploaded, so pages of the previous build stay working during the deploy. Remove the
   * entry after that deploy.
   */
  previous_release?: boolean;
}

export function readDocsCspAllowlist(file: string): DocsScriptHash[] {
  let parsed: { scripts?: unknown };
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read the docs CSP allowlist ${file}: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed.scripts)) throw new Error(`${file}: expected { "scripts": [{ "hash", "source" }] }`);
  const seen = new Set<string>();
  return parsed.scripts.map((entry: DocsScriptHash, index) => {
    if (typeof entry?.hash !== 'string' || !HASH_SOURCE.test(entry.hash)) throw new Error(`${file}: scripts[${index}].hash must be 'sha256-<base64>'`);
    if (typeof entry.source !== 'string' || entry.source.trim().length < 10) throw new Error(`${file}: scripts[${index}] (${entry.hash}) needs a source naming the component that emits it`);
    if (seen.has(entry.hash)) throw new Error(`${file}: ${entry.hash} is listed twice`);
    seen.add(entry.hash);
    return entry;
  });
}

/** The policy computed from a docs build and the allowlist. */
export interface DocsCsp {
  contentSecurityPolicy: string;
  /** Every hash of the policy: the build's, and the previous release's kept for the deploy transition. */
  scriptHashes: string[];
  htmlFiles: number;
  /** Allowlist entries kept only for the deploy transition (`previous_release: true`). */
  previousRelease: string[];
}

function htmlFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.html'))
    .map(entry => path.join(entry.parentPath, entry.name))
    .sort();
}

/**
 * Scans every page of a docs build and checks it against the allowlist. The policy allows exactly the allowlisted
 * hashes, so the header matches the pages it is deployed with. Problems: no pages, what a hash cannot allow
 * (handlers, javascript: URLs), an inline script the allowlist does not name, an allowlist entry the build no longer
 * uses (unless it is marked `previous_release`), and a header over CloudFront's limit.
 */
export function computeDocsCsp(docsDirectory: string, allowlist: readonly DocsScriptHash[]): { csp?: DocsCsp; problems: string[] } {
  const files = htmlFiles(docsDirectory);
  if (files.length === 0) return { problems: [`no HTML files in ${docsDirectory}: build the docs first (npm run build -w @openfatture/docs)`] };
  const found = new Map<string, string[]>();
  const problems: string[] = [];
  for (const file of files) {
    const relative = path.relative(docsDirectory, file).split(path.sep).join('/');
    const scan = scanHtml(readFileSync(file, 'utf8'));
    for (const hash of scan.hashes) found.set(hash, [...(found.get(hash) ?? []), relative]);
    problems.push(...scan.problems.map(problem => `${relative}: ${problem}`));
  }
  const listed = new Map(allowlist.map(entry => [entry.hash, entry]));
  for (const [hash, pages] of found) {
    const entry = listed.get(hash);
    const where = `${pages[0]}${pages.length > 1 ? ` and ${pages.length - 1} more page(s)` : ''}`;
    if (!entry) problems.push(`${where}: inline script ${hash} is not in apps/docs/csp-hashes.json. Review the script; if it is expected, add it with the component that emits it (apps/docs/README.md, "The docs CSP")`);
    else if (entry.previous_release) problems.push(`${where}: inline script ${hash} is marked previous_release in apps/docs/csp-hashes.json but the build still uses it`);
  }
  for (const entry of allowlist) {
    if (!found.has(entry.hash) && !entry.previous_release) problems.push(`apps/docs/csp-hashes.json: ${entry.hash} (${entry.source}) is not in the build. Mark it previous_release: true for one deploy, then remove it`);
  }
  const scriptHashes = allowlist.map(entry => entry.hash).sort();
  const contentSecurityPolicy = docsContentSecurityPolicy(scriptHashes);
  if (contentSecurityPolicy.length > CLOUDFRONT_CSP_MAX_LENGTH) {
    problems.push(`the docs CSP would be ${contentSecurityPolicy.length} characters with ${scriptHashes.length} script hashes, over CloudFront's ${CLOUDFRONT_CSP_MAX_LENGTH}: move inline scripts into files, or see the subdomain fallback in apps/docs/README.md`);
  }
  if (problems.length) return { problems };
  const previousRelease = allowlist.filter(entry => entry.previous_release).map(entry => entry.hash).sort();
  return { csp: { contentSecurityPolicy, scriptHashes, htmlFiles: files.length, previousRelease }, problems };
}

/** The DocsHeaders CSP for the docs build that is deployed with it; throws on any problem of `computeDocsCsp`. */
export function docsCspForBuild(docsDirectory: string, allowlistFile = DOCS_CSP_ALLOWLIST): string {
  const { csp, problems } = computeDocsCsp(docsDirectory, readDocsCspAllowlist(allowlistFile));
  if (!csp) throw new Error(`The docs build ${docsDirectory} cannot be deployed under its CSP:\n- ${problems.join('\n- ')}`);
  return csp.contentSecurityPolicy;
}
