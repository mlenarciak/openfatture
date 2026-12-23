/**
 * tsx scripts/docs-serve.ts [--port <n>] — serves the docs build the way the `/docs/*` CloudFront behaviours do, for
 * the Playwright CSP check (tests/browser/docs.spec.ts) and for local review:
 * - the deployed SpaRouter function code decides redirects and the index.html rewrite (infra/src/spa-router.ts);
 * - every response carries the DocsHeaders policy's headers, with the CSP synthesis computes from the same build and
 *   apps/docs/csp-hashes.json (infra/src/docs-site.ts);
 * - only keys below docs/ exist; a missing key is S3's 403, which the distribution turns into the docs 404 page.
 * Builds the docs first when there is no build. Listens on 127.0.0.1 only.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { PERMISSIONS_POLICY } from '../infra/src/application-stack.js';
import { DOCS_NOT_FOUND_PAGE, docsCspForBuild } from '../infra/src/docs-site.js';
import { spaRouterCode } from '../infra/src/spa-router.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'apps/docs/dist');

const TYPES: Record<string, string> = {
  '.yaml': 'application/yaml', '.mts': 'text/plain; charset=utf-8', '.sh': 'text/plain; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.woff2': 'font/woff2', '.png': 'image/png', '.wasm': 'application/wasm',
};

type CloudFrontRequest = { uri: string; querystring: Record<string, { value: string; multiValue?: { value: string }[] }>; headers: Record<string, { value: string }> };
type CloudFrontResult = CloudFrontRequest | { statusCode: number; headers: Record<string, { value: string }> };

/** The built file for a request path below /docs/, or undefined where S3 would answer 403 (missing, outside, malformed). */
function bucketFile(dist: string, uri: string): string | undefined {
  if (!uri.startsWith('/docs/')) return undefined;
  let key: string;
  try {
    key = decodeURIComponent(uri).slice('/docs/'.length);
  } catch {
    return undefined; // a malformed percent-encoding (URIError) names no key
  }
  const file = path.resolve(dist, key);
  return file.startsWith(dist + path.sep) && existsSync(file) && statSync(file).isFile() ? file : undefined;
}

export function createDocsServer(options: { dist: string; csp: string }) {
  const router = runInNewContext(`${spaRouterCode()}; handler;`) as (event: { request: CloudFrontRequest }) => CloudFrontResult;
  const headers = {
    'Content-Security-Policy': options.csp, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains', 'Permissions-Policy': PERMISSIONS_POLICY, 'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-cache',
  };
  return http.createServer((incoming, response) => {
    const url = new URL(incoming.url ?? '/', 'http://docs.invalid');
    const querystring: CloudFrontRequest['querystring'] = {};
    for (const key of new Set(url.searchParams.keys())) {
      const values = url.searchParams.getAll(key).map(value => ({ value: encodeURIComponent(value) }));
      querystring[key] = values.length > 1 ? { value: values[0]!.value, multiValue: values } : values[0]!;
    }
    const requestHeaders = Object.fromEntries(Object.entries(incoming.headers).filter(([, value]) => typeof value === 'string').map(([name, value]) => [name, { value: value as string }]));
    const result = router({ request: { uri: url.pathname, querystring, headers: requestHeaders } });
    if ('statusCode' in result) {
      response.writeHead(result.statusCode, Object.fromEntries(Object.entries(result.headers).map(([name, value]) => [name, value.value])));
      response.end();
      return;
    }
    const file = bucketFile(options.dist, result.uri);
    if (!file) {
      // The distribution's error response: S3's 403 for a missing key becomes a 404 with the docs 404 page.
      const notFound = bucketFile(options.dist, DOCS_NOT_FOUND_PAGE);
      response.writeHead(404, { ...headers, 'Content-Type': notFound ? TYPES['.html']! : 'application/xml' });
      response.end(notFound ? readFileSync(notFound) : '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>');
      return;
    }
    response.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string' } } });
  const port = Number(values.port ?? process.env.DOCS_PORT ?? 4322);
  if (!existsSync(path.join(dist, 'it', 'index.html'))) execFileSync('npm', ['run', 'build', '-w', '@openfatture/docs'], { cwd: root, stdio: 'inherit' });
  createDocsServer({ dist, csp: docsCspForBuild(dist) }).listen(port, '127.0.0.1', () => console.log(`docs: http://127.0.0.1:${port}/docs/ (CloudFront routing and the DocsHeaders CSP)`));
}
