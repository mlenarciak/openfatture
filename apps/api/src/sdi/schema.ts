import { rulePackFor, todayInRome } from '@openfatture/domain';
import { MAX_INVOICE_FILE_BYTES, selectInvoiceSchemas, validateXsdAll, type SchemaId } from '@openfatture/fatturapa';
import { MAX_FILE_BYTES } from './soap.js';

/**
 * Use the handoff instant for an outgoing file and the gateway's original receipt instant
 * for an incoming file. Queue delays and redrives must not change the latter's verdict.
 */
export async function validDirectXml(bytes: Uint8Array, at: Date, direction: 'incoming' | 'outgoing'): Promise<boolean> {
  // Keep the receiver's 5 MiB limit and the sender's more conservative decimal limit.
  const max_bytes = direction === 'incoming' ? MAX_INVOICE_FILE_BYTES : MAX_FILE_BYTES;
  if (bytes.length > max_bytes) return false;
  const send_date = todayInRome(at);
  let schemas: readonly SchemaId[];
  try {
    schemas = selectInvoiceSchemas({ send_date, adapter: 'sdi-direct', rules: rulePackFor(send_date) }, 'FPR12').schemas;
  } catch (error) {
    // Outside the reviewed calendar, hold the file for review before any network handoff.
    if (error instanceof RangeError) return false;
    throw error;
  }
  const results = await validateXsdAll(bytes, schemas, { max_bytes });
  return results.length > 0 && results.every(result => result.valid);
}
