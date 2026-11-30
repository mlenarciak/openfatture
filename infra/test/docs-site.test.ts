import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ApplicationStack } from '../src/application-stack.js';
import { DataStack } from '../src/data-stack.js';
import { CLOUDFRONT_CSP_MAX_LENGTH, DOCS_KEY_PREFIX, docsContentSecurityPolicy, readDocsCsp } from '../src/docs-site.js';
import { LEGACY_GUIDE_REDIRECTS, spaRouterCode } from '../src/spa-router.js';
import { inlineCode } from './support/synth-profile.js';
import { FIXTURE_SCRIPT_HASH, siteFixture } from './support/site.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = { account: '111111111111', region: 'eu-south-1' };

function route(uri: string, headers: Record<string, string> = {}, domainName?: string, querystring: Record<string, { value: string }> = {}) {
  const request = { uri, querystring, headers: Object.fromEntries(Object.entries({ host: domainName ?? 'd123.cloudfront.net', ...headers }).map(([name, value]) => [name, { value }])) };
  return runInNewContext(`${spaRouterCode(domainName)}; handler(event);`, { event: { request } });
}

test('SpaRouter maps /docs paths to index.html and never to the SPA, while SPA deep links still load the app', () => {
  for (const domainName of [undefined, 'openfatture.com']) {
    const uri = (path: string) => route(path, {}, domainName).uri;
    assert.equal(uri('/docs/it/'), '/docs/it/index.html');
    assert.equal(uri('/docs/en/guides/self-hosting-and-sdi/'), '/docs/en/guides/self-hosting-and-sdi/index.html');
    assert.equal(uri('/docs/en/guides/self-hosting-and-sdi'), '/docs/en/guides/self-hosting-and-sdi/index.html', 'an extensionless docs path is a directory');
    assert.equal(uri('/docs/it'), '/docs/it/index.html');
    for (const file of ['/docs/_astro/page.abc123.js', '/docs/pagefind/pagefind.js', '/docs/pagefind/wasm.it.pagefind', '/docs/llms.txt', '/docs/sitemap-index.xml']) assert.equal(uri(file), file);
    for (const deepLink of ['/documents', '/documents/inv_123', '/auth/callback', '/docsy', '/documentation/x']) assert.equal(uri(deepLink), '/index.html', deepLink);
    assert.equal(uri('/assets/app.js'), '/assets/app.js');
    assert.equal(uri('/config.json'), '/config.json');
  }
});

test('/docs redirects by Accept-Language to /docs/it/ or /docs/en/, Italian by default', () => {
  const location = (acceptLanguage?: string, uri = '/docs/') => {
    const result = route(uri, acceptLanguage === undefined ? {} : { 'accept-language': acceptLanguage });
    assert.equal(result.statusCode, 302);
    assert.equal(result.headers['cache-control'].value, 'no-store');
    return result.headers.location.value;
  };
  assert.equal(location(undefined), '/docs/it/');
  assert.equal(location(undefined, '/docs'), '/docs/it/');
  assert.equal(location('en-GB,en;q=0.9'), '/docs/en/');
  assert.equal(location('it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7'), '/docs/it/');
  assert.equal(location('de-DE,de;q=0.9,en;q=0.5'), '/docs/en/', 'the best supported language wins');
  assert.equal(location('en;q=0.2, it;q=0.8'), '/docs/it/', 'quality, not order, decides');
  assert.equal(location('fr-FR, *;q=0.5'), '/docs/it/');
  assert.equal(location('en;q=0'), '/docs/it/', 'q=0 means not acceptable');
  assert.equal(route('/docs/', { 'accept-language': 'en' }, undefined, { ref: { value: 'app' } }).headers.location.value, '/docs/en/?ref=app');
});

test('the old static guides redirect permanently to their docs pages, keeping the query string', () => {
  for (const [from, to] of Object.entries(LEGACY_GUIDE_REDIRECTS)) {
    const result = route(from, {}, 'openfatture.com', { from: { value: 'app' } });
    assert.equal(result.statusCode, 301, from);
    assert.equal(result.headers.location.value, `${to}?from=app`);
    const [, locale, ...slug] = to.split('/').filter(Boolean);
    const source = path.join(repoRoot, 'apps/docs/src/content/docs', locale!, `${slug.join('/')}.md`);
    assert.ok(existsSync(source), `${from} redirects to ${to}, which has no page (${source})`);
    // Where no CloudFront runs (vite dev, a self-hosted static server), the stub left in the SPA build redirects the same way.
    const stub = readFileSync(path.join(repoRoot, 'apps/web/public', from), 'utf8');
    assert.match(stub, new RegExp(`<meta http-equiv="refresh" content="0; url=${to}">`), `${from} stub`);
  }
  assert.equal(route('/guida.html').headers.location.value, '/docs/it/guides/guida-rapida-aziende/', 'without a custom domain too');
  const cloudFrontHost = runInNewContext(`${spaRouterCode('openfatture.com')}; handler(event);`, { event: { request: { uri: '/docs/it/', querystring: {}, headers: { host: { value: 'd123.cloudfront.net' } } } } });
  assert.equal(cloudFrontHost.headers.location.value, 'https://openfatture.com/docs/it/', 'the canonical-host redirect comes first');
});

test('the router fits the CloudFront Functions size quota (10 KB)', () => {
  assert.ok(Buffer.byteLength(spaRouterCode('openfatture.com')) < 10 * 1024);
});

test('the docs CSP allows scripts only from self or by hash and fits the CloudFront header limit', () => {
  const policy = docsContentSecurityPolicy([FIXTURE_SCRIPT_HASH, FIXTURE_SCRIPT_HASH]);
  const scripts = /script-src ([^;]+)/.exec(policy)![1]!.split(' ');
  assert.deepEqual(scripts, ["'self'", "'wasm-unsafe-eval'", FIXTURE_SCRIPT_HASH], 'duplicates collapse; no unsafe-inline or unsafe-eval');
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /connect-src 'self';/, 'no outbound connections from the docs');
  assert.throws(() => docsContentSecurityPolicy(["'unsafe-inline'"]), /Invalid CSP script hash/);
  // Headroom: how many distinct inline scripts the docs can carry before the subdomain fallback is needed.
  const hashes = (count: number) => Array.from({ length: count }, (_, index) => `'sha256-${String(index).padStart(43, 'A')}='`);
  const fits = Array.from({ length: 60 }, (_, count) => count).filter(count => docsContentSecurityPolicy(hashes(count)).length <= CLOUDFRONT_CSP_MAX_LENGTH).pop()!;
  assert.ok(fits >= 20, `only ${fits} script hashes fit`);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-csp-'));
  const write = (name: string, record: unknown) => { const file = path.join(dir, name); writeFileSync(file, JSON.stringify(record)); return file; };
  const tooMany = hashes(fits + 1);
  assert.throws(() => readDocsCsp(write('long.json', { contentSecurityPolicy: docsContentSecurityPolicy(tooMany), scriptHashes: tooMany, htmlFiles: 1 })), /over CloudFront's 1783/);
  assert.throws(() => readDocsCsp(write('stale.json', { contentSecurityPolicy: "script-src 'self'", scriptHashes: [], htmlFiles: 1 })), /older policy: rebuild the docs/);
  assert.throws(() => readDocsCsp(path.join(dir, 'missing.json')), /Build the docs first/);
});

/** What `aws s3 sync --delete` with the deployment's filters deletes: keys under the prefix that the source lacks, except excluded ones. */
function pruned(existing: string[], source: string[], deployment: { DestinationBucketKeyPrefix?: string; Exclude?: string[] }) {
  const prefix = deployment.DestinationBucketKeyPrefix ?? '';
  // The CLI's filters are fnmatch patterns relative to the prefix, where * also matches '/'.
  const excluded = (key: string) => (deployment.Exclude ?? []).some(pattern => new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(key));
  return existing.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)).filter(key => !source.includes(key) && !excluded(key)).map(key => prefix + key);
}

test('the docs get their own behaviour, policy and deployment, and the SPA deployment never prunes docs/', () => {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-synth-')) });
  const data = new DataStack(app, 'Openfatture-prod-Data', { env, stage: 'prod' });
  const site = siteFixture('docs-stack');
  const template = Template.fromStack(new ApplicationStack(app, 'Openfatture-prod-App', { env, data, stage: 'prod', ...site, apiCode: inlineCode(), opsCode: inlineCode() }));

  const policies = template.findResources('AWS::CloudFront::ResponseHeadersPolicy');
  const policyId = (prefix: string) => Object.keys(policies).find(id => id.startsWith(prefix))!;
  const csp = (id: string) => policies[id]!.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy as string;
  const docsCsp = csp(policyId('DocsHeaders'));
  assert.equal(docsCsp, readDocsCsp(site.docsCspFile));
  assert.ok(docsCsp.includes(FIXTURE_SCRIPT_HASH));
  assert.ok(docsCsp.length <= CLOUDFRONT_CSP_MAX_LENGTH);
  assert.doesNotMatch(/script-src ([^;]+)/.exec(docsCsp)![1]!, /unsafe-inline|'unsafe-eval'/);
  assert.match(csp(policyId('WebHeaders')), /script-src 'self'; /, 'the SPA keeps its strict CSP');
  const docsHeaders = policies[policyId('DocsHeaders')]!.Properties.ResponseHeadersPolicyConfig;
  assert.equal(docsHeaders.SecurityHeadersConfig.FrameOptions.FrameOption, 'DENY');
  assert.ok(docsHeaders.SecurityHeadersConfig.StrictTransportSecurity);
  assert.deepEqual(docsHeaders.CustomHeadersConfig.Items.map((item: { Header: string }) => item.Header).sort(), ['Cache-Control', 'Cross-Origin-Opener-Policy', 'Permissions-Policy']);

  const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0]!.Properties.DistributionConfig;
  const docsBehaviour = distribution.CacheBehaviors.find((behaviour: { PathPattern: string }) => behaviour.PathPattern === '/docs/*');
  assert.ok(docsBehaviour, 'a /docs/* behaviour exists');
  assert.deepEqual(docsBehaviour.ResponseHeadersPolicyId, { Ref: policyId('DocsHeaders') });
  assert.equal(docsBehaviour.ViewerProtocolPolicy, 'redirect-to-https');
  assert.equal(docsBehaviour.TargetOriginId, distribution.DefaultCacheBehavior.TargetOriginId, 'same private bucket origin');
  assert.deepEqual(docsBehaviour.FunctionAssociations, distribution.DefaultCacheBehavior.FunctionAssociations, 'the same SpaRouter, on viewer request');
  assert.deepEqual(distribution.DefaultCacheBehavior.ResponseHeadersPolicyId, { Ref: policyId('WebHeaders') });

  template.resourceCountIs('Custom::CDKBucketDeployment', 2);
  const deployments = template.findResources('Custom::CDKBucketDeployment');
  const props = (prefix: string) => Object.entries(deployments).find(([id]) => id.startsWith(prefix))![1].Properties;
  const web = props('WebDeployment');
  const docs = props('DocsDeployment');
  assert.deepEqual(web.DestinationBucketName, docs.DestinationBucketName, 'one web bucket');
  assert.equal(web.Prune, true);
  assert.deepEqual(web.Exclude, ['docs/*']);
  assert.equal(web.DestinationBucketKeyPrefix, undefined);
  assert.equal(docs.Prune, true);
  assert.equal(docs.DestinationBucketKeyPrefix, DOCS_KEY_PREFIX);
  assert.deepEqual(docs.DistributionPaths, ['/docs/*']);
  const bucket = ['index.html', 'config.json', 'assets/old.js', 'docs/it/index.html', 'docs/_astro/page.js', 'docs/pagefind/pagefind.js', 'docsy.html'];
  assert.deepEqual(pruned(bucket, ['index.html', 'config.json'], web), ['assets/old.js', 'docsy.html'], 'an SPA deploy prunes only SPA files');
  assert.deepEqual(pruned(bucket, ['it/index.html', 'pagefind/pagefind.js'], docs), ['docs/_astro/page.js'], 'a docs deploy prunes only below docs/');
  // One handler Lambda serves both deployments, logging to the existing WebDeploymentLogs group.
  const handlers = Object.values(template.findResources('AWS::Lambda::Function')).filter(fn => fn.Properties.Layers);
  assert.equal(handlers.length, 1);
  assert.match(handlers[0]!.Properties.LoggingConfig.LogGroup.Ref, /^WebDeploymentLogs[0-9A-F]{8}$/);
});

test('synthesis fails without a docs build, and the web build may not claim the docs prefix', () => {
  const build = (overrides: Partial<ReturnType<typeof siteFixture>>) => {
    const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-missing-')) });
    const data = new DataStack(app, 'Openfatture-prod-Data', { env, stage: 'prod' });
    return () => new ApplicationStack(app, 'Openfatture-prod-App', { env, data, stage: 'prod', ...siteFixture('docs-missing'), ...overrides, apiCode: inlineCode(), opsCode: inlineCode() });
  };
  assert.throws(build({ docsDirectory: mkdtempSync(path.join(os.tmpdir(), 'openfatture-docs-empty-')) }), /Build the docs first/);
  assert.throws(build({ docsCspFile: path.join(os.tmpdir(), 'openfatture-no-such-docs-csp.json') }), /Build the docs first/);
  const web = siteFixture('docs-in-web').webDirectory;
  mkdirSync(path.join(web, 'docs'));
  assert.throws(build({ webDirectory: web }), /must not contain docs\//);
});
