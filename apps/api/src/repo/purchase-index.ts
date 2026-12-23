import { z } from 'zod';
import { canonicalizeDecimal, civilDateSchema, isCivilDate, isValidDecimal } from '@openfatture/domain';

const text = z.string().min(1).max(160).nullable();
const fields = z.object({
  index: z.int().min(1).max(50), number: text, date: civilDateSchema.nullable(), document_type: text,
  currency: text, document_total: z.string().max(40).nullable(),
});
export const supplierLookup = z.object({
  source_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  supplier: z.object({ name: text, vat_country: text, vat_number: text }),
  body_count: z.int().positive(), documents: z.array(fields).min(1).max(50),
}).refine(value => value.documents.length === Math.min(50, value.body_count) &&
  value.documents.every((row, i) => row.index === i + 1));
export type SupplierLookup = z.output<typeof supplierLookup>;
type DocumentFields = Omit<z.output<typeof fields>, 'date'> & { date: string | null };
interface IndexSource {
  supplier: SupplierLookup['supplier'];
  body_count: number;
  bodies: readonly DocumentFields[];
}

/** A discovery hint, never a posting or routing input. A missing hint cannot interrupt delivery.
 * Keep only supplier identification and six bounded fields per body. No lines, contacts or file bytes. */
export function lookupFor(sha: string, value?: IndexSource | null): SupplierLookup | undefined {
  if (!value) return;
  const documents = value.bodies.slice(0, 50).map(body => ({
    index: body.index, date: isCivilDate(body.date) ? body.date : null,
    document_type: body.document_type, number: body.number, currency: body.currency,
    document_total: isValidDecimal(body.document_total, 'amount') ? canonicalizeDecimal(body.document_total, 'amount') : null,
  }));
  const parsed = supplierLookup.safeParse({ source_sha256: sha, supplier: value.supplier, body_count: value.body_count, documents });
  if (parsed.success && Buffer.byteLength(JSON.stringify(parsed.data)) <= 48 * 1024) return parsed.data;
}
