/**
 * npm run build -w @openfatture/docs (after `astro build`), or: tsx scripts/docs-csp.ts [--dist <dir>] [--allowlist <file>]
 *
 * The docs CSP gate (ARCH-07). It hashes every inline <script> of the docs build and checks the hashes against the
 * reviewed allowlist apps/docs/csp-hashes.json, from which the CDK app builds the `/docs/*` response-headers policy
 * (infra/src/docs-site.ts). It fails on an inline script the allowlist does not name, on a stale allowlist entry, on
 * what a hash cannot allow (inline event handlers, javascript: URLs) and on a header over CloudFront's limit.
 * Synthesis runs the same check against the build it deploys, so nothing here is written to disk.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CLOUDFRONT_CSP_MAX_LENGTH, computeDocsCsp, DOCS_CSP_ALLOWLIST, readDocsCspAllowlist } from '../infra/src/docs-site.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DOCS_DIST = path.join(root, 'apps/docs/dist');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { dist: { type: 'string' }, allowlist: { type: 'string' } } });
  const dist = path.resolve(values.dist ?? DOCS_DIST);
  const { csp, problems } = computeDocsCsp(dist, readDocsCspAllowlist(path.resolve(values.allowlist ?? DOCS_CSP_ALLOWLIST)));
  if (!csp) {
    for (const problem of problems) console.error(`docs-csp: ${problem}`);
    process.exitCode = 1;
  } else {
    const transition = csp.previousRelease.length ? `; ${csp.previousRelease.length} previous-release hash(es) kept for the deploy transition (remove them after the next deploy)` : '';
    console.log(`docs-csp: ${csp.scriptHashes.length - csp.previousRelease.length} allowlisted inline script hashes across ${csp.htmlFiles} pages${transition}; CSP ${csp.contentSecurityPolicy.length}/${CLOUDFRONT_CSP_MAX_LENGTH} characters`);
  }
}
