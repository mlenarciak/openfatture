import { readFileSync } from 'node:fs';

/**
 * The docs site at https://openfatture.com/docs/ (plan §6, ADR-0010, ARCH-07). It shares the web bucket and
 * distribution with the SPA, but has its own behaviour, its own response-headers policy and its own deployment:
 * - the SPA's strict CSP would block Starlight's inline scripts, so `/docs/*` gets a CSP that allows exactly the
 *   inline scripts of the build, by SHA-256 hash (scripts/docs-csp.ts writes the hashes after `astro build`);
 * - the SPA deployment excludes `docs/*` from its prune, and the docs deployment prunes only below `docs/`.
 */
export const DOCS_PATH_PATTERN = '/docs/*';
/** Key prefix of the docs in the web bucket; the SPA deployment never writes or prunes below it. */
export const DOCS_KEY_PREFIX = 'docs/';
/** The SPA deployment's exclude filter (`aws s3 sync --exclude`, where `*` also matches `/`). */
export const DOCS_PRUNE_EXCLUDE = `${DOCS_KEY_PREFIX}*`;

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

/** What scripts/docs-csp.ts writes next to the docs build (apps/docs/docs-csp.json). */
export interface DocsCspRecord {
  contentSecurityPolicy: string;
  scriptHashes: string[];
  htmlFiles: number;
}

/**
 * Reads and checks docs-csp.json: the policy must be the one this module builds from the recorded hashes (a
 * stale file from an older policy fails) and must fit CloudFront's header limit.
 */
export function readDocsCsp(file: string): string {
  let record: DocsCspRecord;
  try {
    record = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Build the docs first (npm run build -w @openfatture/docs): cannot read ${file}: ${(error as Error).message}`);
  }
  if (!Array.isArray(record.scriptHashes) || typeof record.contentSecurityPolicy !== 'string') throw new Error(`${file} is not a docs CSP record`);
  const expected = docsContentSecurityPolicy(record.scriptHashes);
  if (record.contentSecurityPolicy !== expected) throw new Error(`${file} was written by an older policy: rebuild the docs (npm run build -w @openfatture/docs)`);
  if (expected.length > CLOUDFRONT_CSP_MAX_LENGTH) throw new Error(`The docs CSP is ${expected.length} characters, over CloudFront's ${CLOUDFRONT_CSP_MAX_LENGTH}`);
  return expected;
}
