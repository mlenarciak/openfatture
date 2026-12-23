export const canonical = (x: unknown): string => Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']'
  : x && typeof x === 'object' ? '{' + Object.keys(x).sort().map(key =>
    JSON.stringify(key) + ':' + canonical((x as Record<string, unknown>)[key])).join(',') + '}' : JSON.stringify(x);


export async function checksum(value: unknown): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value))));
  return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
}
