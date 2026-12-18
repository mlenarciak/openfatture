import { rulePackFor, todayInRome } from '@openfatture/domain';
import { selectInvoiceSchemas, validateXsdAll } from '@openfatture/fatturapa';
import { MAX_FILE_BYTES } from './soap.js';

/**
 * Use the handoff instant for an outgoing file and the gateway's original receipt instant
 * for an incoming file. Queue delays and redrives must not change the latter's verdict.
 */
export async function validDirectXml(bytes: Uint8Array, at: Date): Promise<boolean> {
  const send_date = todayInRome(at);
  const { schemas } = selectInvoiceSchemas({ send_date, adapter: 'sdi-direct', rules: rulePackFor(send_date) }, 'FPR12');
  const results = await validateXsdAll(bytes, schemas, { max_bytes: MAX_FILE_BYTES });
  return results.length > 0 && results.every(result => result.valid);
}
