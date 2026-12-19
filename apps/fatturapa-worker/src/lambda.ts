/**
 * The Lambda entry of the fatturapa worker, bundled by `bundle.ts`: libxml2's WebAssembly is inlined in
 * `libxml2-wasm`, and the vendored XSDs are embedded as bytes below, so nothing is read from disk. They
 * still pass the length and sha256 check of `references/sources.json` (`loadReference`) before any use.
 */
import { setReferenceLoader } from '@openfatture/fatturapa/references';
import fpr123 from '@openfatture/fatturapa/references/Schema_VFPR12_v1.2.3.xsd';
import fpr124 from '@openfatture/fatturapa/references/Schema_VFPR12_v1.2.4.xsd';
import fsm102 from '@openfatture/fatturapa/references/Schema_VFSM10v_1.0.2.xsd';
import fsm103 from '@openfatture/fatturapa/references/Schema_VFSM10_v1.0.3.xsd';
import receiptsPa from '@openfatture/fatturapa/references/MessaggiTypes_v1.1.xsd';
import receiptsB2b from '@openfatture/fatturapa/references/MessaggiFatturaTypes_v1.0.xsd';
import xmldsig from '@openfatture/fatturapa/references/xmldsig-core-schema.xsd';
import { handle } from './handler.js';

const EMBEDDED: Readonly<Record<string, Uint8Array>> = {
  'Schema_VFPR12_v1.2.3.xsd': fpr123, 'Schema_VFPR12_v1.2.4.xsd': fpr124,
  'Schema_VFSM10v_1.0.2.xsd': fsm102, 'Schema_VFSM10_v1.0.3.xsd': fsm103,
  'MessaggiTypes_v1.1.xsd': receiptsPa, 'MessaggiFatturaTypes_v1.0.xsd': receiptsB2b, 'xmldsig-core-schema.xsd': xmldsig,
};
setReferenceLoader(async file => {
  const bytes = EMBEDDED[file];
  if (!bytes) throw new Error(`The worker bundle does not embed ${file}`);
  return bytes;
});

/**
 * An unexpected failure fails the invocation (the Errors alarm counts it) with only the error's name: libxml2 and the
 * renderer can quote the document in their messages, and the document never reaches the logs.
 */
export async function handler(event: unknown) {
  try {
    return await handle(event);
  } catch (error) {
    throw new Error(`fatturapa-worker failed (${error instanceof Error ? error.name : typeof error})`);
  }
}
