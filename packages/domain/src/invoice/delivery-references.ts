import { deliveryReferencesSchema, type InvoiceDocumentLine } from './model.js';

const root = '/references/delivery_notes';

/**
 * Supported goods scenario, independently checked at derivation and at the XML boundary.
 * Refer to every final invoice line, including when the XML will omit the redundant list.
 * Leave ordinary TD24 documented services without a DDT alone.
 */
export function deliveryReferenceProblem(input: unknown, documentType: string, date: string,
  lines: readonly Pick<InvoiceDocumentLine, 'number' | 'derived'>[]): string | undefined {
  if (input === undefined) return;
  if (documentType !== 'TD24' || lines.some((line, index) => line.number !== index + 1 || line.derived)) return root;
  const parsed = deliveryReferencesSchema.safeParse(input);
  if (!parsed.success) return root;
  const seen = new Set<string>();
  const linked = new Set<number>();
  for (const [i, note] of parsed.data.entries()) {
    const pointer = `${root}/${i}`;
    if (note.date > date || note.date.slice(0, 7) !== date.slice(0, 7)) return pointer + '/date';
    const number = note.number.toUpperCase();
    if (seen.has(number)) return pointer + '/number';
    seen.add(number);
    for (const [j, value] of note.lines.entries()) {
      if (value > lines.length || linked.has(value) || (j > 0 && value <= note.lines[j - 1]!)) return `${pointer}/lines/${j}`;
      linked.add(value);
    }
  }
  return linked.size === lines.length ? undefined : root;
}
