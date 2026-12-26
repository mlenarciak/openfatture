/** Data-only rule metadata for Lambda consumers that do not load XML schema files. */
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
