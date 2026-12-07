/**
 * The viewer-request function of the default and the `/docs/*` behaviours (CloudFront Functions, JS 2.0 runtime).
 * - Viewer redirects happen before the SPA loads, keeping PKCE state on the canonical origin.
 * - The SPA's routes rewrite to /index.html; `/docs/` paths never do: a directory or extensionless docs path maps to
 *   its `index.html` (the bucket is private behind origin access control, so S3 has no index documents).
 * - `/docs` and `/docs/` redirect to a locale by Accept-Language, Italian by default (plan §6).
 * - The old static guides redirect permanently to their docs pages (PR-12).
 * - `/status` is a static page, not an SPA route, so that it still loads when the app does not (PR-24, plan §4.9).
 */
export const DOCS_LOCALES = ['it', 'en'] as const;
export const DEFAULT_DOCS_LOCALE = 'it';

/** The hand-maintained HTML guides once served from apps/web/public, now pages of the docs site. */
export const LEGACY_GUIDE_REDIRECTS: Readonly<Record<string, string>> = {
  '/guida.html': '/docs/it/guides/guida-rapida-aziende/',
  '/self-hosting-and-sdi.html': '/docs/en/guides/self-hosting-and-sdi/',
  '/sdi-integration-testing.html': '/docs/en/guides/sdi-integration-testing/',
};

/** Extensionless paths served by a static file of the web build. */
export const STATIC_PAGES: Readonly<Record<string, string>> = { '/status': '/status.html' };

export function spaRouterCode(domainName?: string): string {
  const canonical = domainName
    ? `if (request.headers.host.value.toLowerCase() !== ${JSON.stringify(domainName)}) return redirect(302, 'https://' + ${JSON.stringify(domainName)} + uri + query(request.querystring), 'no-store');`
    : '';
  return `var LEGACY = ${JSON.stringify(LEGACY_GUIDE_REDIRECTS)};
var STATIC = ${JSON.stringify(STATIC_PAGES)};
function query(querystring) {
  var pairs = [];
  for (var key in querystring) {
    var field = querystring[key];
    var values = field.multiValue || [field];
    for (var i = 0; i < values.length; i++) pairs.push(key + '=' + values[i].value);
  }
  return pairs.length ? '?' + pairs.join('&') : '';
}
function redirect(statusCode, location, cacheControl) {
  return { statusCode: statusCode, statusDescription: statusCode === 301 ? 'Moved Permanently' : 'Found', headers: {
    location: { value: location },
    'cache-control': { value: cacheControl }
  } };
}
function docsLocale(header) {
  var best = ${JSON.stringify(DEFAULT_DOCS_LOCALE)}, bestQuality = 0;
  var ranges = header ? header.value.split(',') : [];
  for (var i = 0; i < ranges.length; i++) {
    var parts = ranges[i].split(';');
    var language = parts[0].trim().toLowerCase().split('-')[0];
    var quality = 1;
    for (var j = 1; j < parts.length; j++) { var parameter = parts[j].trim(); if (parameter.indexOf('q=') === 0) quality = parseFloat(parameter.slice(2)); }
    if (${JSON.stringify(DOCS_LOCALES)}.indexOf(language) !== -1 && quality > bestQuality) { best = language; bestQuality = quality; }
  }
  return best;
}
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  ${canonical}
  if (LEGACY[uri]) return redirect(301, LEGACY[uri] + query(request.querystring), 'public, max-age=3600');
  if (uri === '/docs' || uri === '/docs/') return redirect(302, '/docs/' + docsLocale(request.headers['accept-language']) + '/' + query(request.querystring), 'no-store');
  if (STATIC[uri]) { request.uri = STATIC[uri]; return request; }
  var file = uri.split('/').pop();
  if (uri.indexOf('/docs/') === 0) {
    if (file === '') request.uri = uri + 'index.html';
    else if (!file.includes('.')) request.uri = uri + '/index.html';
    return request;
  }
  if (!file.includes('.')) request.uri = '/index.html';
  return request;
}`;
}
