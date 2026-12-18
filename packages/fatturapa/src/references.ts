/**
 * The vendored FatturaPA and SdI references (plan §3.7, PR-13): XSD 1.2.3 and 1.2.4, VFSM10 1.0.2 and 1.0.3,
 * the two receipt schemas and the W3C signature schema they import, each pinned in
 * `references/sources.json` with its URL, retrieval date, length and sha256.
 *
 * `loadReference()` reads a vendored file and refuses it unless its length and sha256 match the
 * manifest. By default it reads next to this module (`node:fs` for a `file:` URL, `fetch` otherwise,
 * as in the browser); a bundle that moves the files sets its own loader with `setReferenceLoader()`.
 */
import manifest from '../references/sources.json' with { type: 'json' };

export type SchemaId = 'fatturapa-1.2.3' | 'fatturapa-1.2.4' | 'fsm-1.0.2' | 'fsm-1.0.3' | 'receipts-pa-1.1' | 'receipts-b2b-1.0';
export const schemaIds = ['fatturapa-1.2.3', 'fatturapa-1.2.4', 'fsm-1.0.2', 'fsm-1.0.3', 'receipts-pa-1.1', 'receipts-b2b-1.0'] as const satisfies readonly SchemaId[];

export interface ReferenceSource {
  readonly id: string;
  readonly kind: 'xsd' | 'document';
  readonly document: string;
  readonly file?: string;
  readonly url: string;
  /** Byte-identical PA publication of the ordinary schema, verified against the same digest. */
  readonly pa_url?: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly vendored: boolean;
  readonly downloadedAt: string;
  readonly namespace?: string;
  readonly root?: string;
  /** For an invoice schema: the SdI reception dates it applies to (inclusive). */
  readonly reception?: { readonly from: string; readonly to?: string };
}

export const REFERENCES: { readonly page: string; readonly reviewedAt: string; readonly sources: readonly ReferenceSource[] } = manifest as never;

/** The manifest entry of a vendored file or a schema. */
export function referenceSource(id: string): ReferenceSource {
  const source = REFERENCES.sources.find(entry => entry.id === id);
  if (!source) throw new RangeError(`Unknown reference: ${id}`);
  return source;
}

export class ReferenceIntegrityError extends Error {
  constructor(readonly file: string, readonly reason: 'length' | 'sha256' | 'not_vendored') {
    super(`Vendored reference ${file} failed its ${reason} check against references/sources.json`);
    this.name = 'ReferenceIntegrityError';
  }
}

export type ReferenceLoader = (file: string) => Promise<Uint8Array>;

const defaultLoader: ReferenceLoader = async file => {
  const url = new URL(`../references/${file}`, import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return new Uint8Array(await readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot load the vendored reference ${file}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

let loader: ReferenceLoader = defaultLoader;
const cache = new Map<string, Promise<Uint8Array>>();

/** Replaces how vendored files are read (for a bundle that serves them elsewhere). Clears the cache. */
export function setReferenceLoader(custom: ReferenceLoader | undefined): void {
  loader = custom ?? defaultLoader;
  cache.clear();
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The bytes of a vendored file, after its length and sha256 check. */
export function loadReference(file: string): Promise<Uint8Array> {
  let pending = cache.get(file);
  if (!pending) {
    pending = (async () => {
      const source = REFERENCES.sources.find(entry => entry.file === file);
      if (!source?.vendored) throw new ReferenceIntegrityError(file, 'not_vendored');
      const bytes = await loader(file);
      if (bytes.byteLength !== source.bytes) throw new ReferenceIntegrityError(file, 'length');
      if (await sha256Hex(bytes) !== source.sha256) throw new ReferenceIntegrityError(file, 'sha256');
      return bytes;
    })();
    cache.set(file, pending);
    pending.catch(() => cache.delete(file));
  }
  return pending;
}
