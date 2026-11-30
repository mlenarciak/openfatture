/**
 * Browser caching of Vite's content-hashed bundles (PR-04). The S3 objects keep `Cache-Control: no-cache`, the safe
 * default for every path: index.html and config.json must never stay in a browser for a year. Only successful
 * responses under /assets/* are made immutable, at the edge, by a viewer-response function. CloudFront does not run
 * viewer-response functions for origin errors (400 or higher), and the function checks the status anyway, so a
 * missing asset is never cached by browsers. Removing the behaviour (a revert) therefore falls back to no-cache.
 */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export function assetCacheHeadersCode(): string {
  return `function handler(event) {
    var response = event.response;
    if (response.statusCode === 200 || response.statusCode === 304) response.headers['cache-control'] = { value: ${JSON.stringify(IMMUTABLE_CACHE_CONTROL)} };
    return response;
  }`;
}
