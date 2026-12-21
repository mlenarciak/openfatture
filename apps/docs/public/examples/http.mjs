export async function* pages(get, path, filters = {}) {
  const params = new URLSearchParams(filters);
  const seen = new Set([params.get('cursor')]);
  for (;;) {
    const page = await get(path + '?' + params);
    yield* page.data;
    if (!page.has_more) break;
    if (!page.next_cursor || seen.has(page.next_cursor)) {
      throw new Error('Invalid continuation');
    }
    seen.add(page.next_cursor);
    params.set('cursor', page.next_cursor);
  }
}

export async function readArtifact(response) {
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    const link = await response.json();
    const url = new URL(link.url);
    if (link.object !== 'artifact_link' || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Unexpected artifact link');
    }
    return { url: link.url, expiresAt: link.expires_at };
  }
  if (type === 'application/pdf' || type === 'application/xml' || type === 'text/xml') {
    return { file: await response.blob() };
  }
  throw new Error('Unexpected content type');
}
