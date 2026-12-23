export const canonical = (x: unknown): string => Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']'
  : x && typeof x === 'object' ? '{' + Object.keys(x).sort().map(key =>
    JSON.stringify(key) + ':' + canonical((x as Record<string, unknown>)[key])).join(',') + '}' : JSON.stringify(x);

export async function checksum(value: unknown): Promise<string> {
  return byteDigest(new TextEncoder().encode(canonical(value)));
}

export async function byteDigest(bytes: BufferSource): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
}
