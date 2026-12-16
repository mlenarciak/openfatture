/** A key anywhere in the query string, or as a whole path segment word (`/v1/x/of_live_…`). */
const KEY_IN_QUERY = /of_(?:test|live|manage)_[0-9a-z]/i;
const KEY_IN_PATH = /(?:^|[^0-9a-z])of_(?:test|live|manage)_[0-9a-z]/i;
/** Percent-decodes up to three times (double encoding included) and never fails on a malformed escape. */
function decoded(text: string): string {
  let current = text;
  for (let pass = 0; pass < 3; pass++) {
    const next = current.replace(/\+/g, ' ').replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === current) break;
    current = next;
  }
  return current;
}
/** True when the URL carries an `of_test_`, `of_live_` or `of_manage_` key: URLs end up in logs, proxies and browser history. */
export function keyInUrl(url: string): boolean {
  const queryStart = url.indexOf('?');
  const path = queryStart < 0 ? url : url.slice(0, queryStart);
  return KEY_IN_PATH.test(decoded(path)) || (queryStart >= 0 && KEY_IN_QUERY.test(decoded(url.slice(queryStart + 1))));
}

/**
 * Keep the original escaped path on ordinary requests, including malformed ones. Never reflect a query string.
 * If someone encoded a key in the path, mask the decoded segment before serializing a log or problem response.
 */
export function safeRequestPath(url: string): string {
  const path = url.split('?')[0] ?? '';
  const plain = decoded(path);
  return KEY_IN_QUERY.test(plain)
    ? plain.replace(/of_(?:test|live|manage)_[0-9a-z]+/gi, 'of_***').replace(/[\r\n]/g, '')
    : path;
}
