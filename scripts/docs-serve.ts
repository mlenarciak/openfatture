/**
 * tsx scripts/docs-serve.ts [--port <n>] — serves the docs build the way the `/docs/*` CloudFront behaviour does, for
 * the Playwright CSP check (tests/browser/docs.spec.ts) and for local review:
 * - the deployed SpaRouter function code decides redirects and the index.html rewrite (infra/src/spa-router.ts);
 * - every response carries the DocsHeaders policy's headers, with the CSP from apps/docs/docs-csp.json;
 * - only keys below docs/ exist, and a missing key answers 403, as S3 does behind origin access control.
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
import { readDocsCsp } from '../infra/src/docs-site.js';
import { spaRouterCode } from '../infra/src/spa-router.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'apps/docs/dist');
const cspFile = path.join(root, 'apps/docs/docs-csp.json');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.woff2': 'font/woff2', '.png': 'image/png', '.wasm': 'application/wasm',
};

type CloudFrontRequest = { uri: string; querystring: Record<string, { value: string; multiValue?: { value: string }[] }>; headers: Record<string, { value: string }> };
type CloudFrontResult = CloudFrontRequest | { statusCode: number; headers: Record<string, { value: string }> };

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
    const key = decodeURIComponent(result.uri).replace(/^\/docs\//, '');
    const file = path.resolve(options.dist, key);
    const inside = result.uri.startsWith('/docs/') && file.startsWith(options.dist + path.sep);
    if (!inside || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(403, { ...headers, 'Content-Type': 'application/xml' });
      response.end('<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>');
      return;
    }
    response.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string' } } });
  const port = Number(values.port ?? process.env.DOCS_PORT ?? 4322);
  if (!existsSync(path.join(dist, 'it', 'index.html')) || !existsSync(cspFile)) execFileSync('npm', ['run', 'build', '-w', '@openfatture/docs'], { cwd: root, stdio: 'inherit' });
  createDocsServer({ dist, csp: readDocsCsp(cspFile) }).listen(port, '127.0.0.1', () => console.log(`docs: http://127.0.0.1:${port}/docs/ (CloudFront routing and the DocsHeaders CSP)`));
}
