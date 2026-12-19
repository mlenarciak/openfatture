/**
 * The Lambda entry of the provider worker (infra/src/events.ts), bundled by `provider-worker-bundle.ts`: the sandbox
 * validates every file as SdI would (libxml2's WebAssembly, inlined in `libxml2-wasm`), against the vendored XSDs,
 * embedded here as bytes so nothing is read from disk; they still pass the length and sha256 check of
 * `references/sources.json` (`loadReference`) before any use. As the fatturapa worker's entry does (PR-20).
 */
import { setReferenceLoader } from '@openfatture/fatturapa/references';
import fpr123 from '@openfatture/fatturapa/references/Schema_VFPR12_v1.2.3.xsd';
import fpr124 from '@openfatture/fatturapa/references/Schema_VFPR12_v1.2.4.xsd';
import fsm102 from '@openfatture/fatturapa/references/Schema_VFSM10v_1.0.2.xsd';
import fsm103 from '@openfatture/fatturapa/references/Schema_VFSM10_v1.0.3.xsd';
import receiptsPa from '@openfatture/fatturapa/references/MessaggiTypes_v1.1.xsd';
import receiptsB2b from '@openfatture/fatturapa/references/MessaggiFatturaTypes_v1.0.xsd';
import xmldsig from '@openfatture/fatturapa/references/xmldsig-core-schema.xsd';

const EMBEDDED: Readonly<Record<string, Uint8Array>> = {
  'Schema_VFPR12_v1.2.3.xsd': fpr123, 'Schema_VFPR12_v1.2.4.xsd': fpr124,
  'Schema_VFSM10v_1.0.2.xsd': fsm102, 'Schema_VFSM10_v1.0.3.xsd': fsm103,
  'MessaggiTypes_v1.1.xsd': receiptsPa, 'MessaggiFatturaTypes_v1.0.xsd': receiptsB2b, 'xmldsig-core-schema.xsd': xmldsig,
};
setReferenceLoader(async file => {
  const bytes = EMBEDDED[file];
  if (!bytes) throw new Error(`The provider worker bundle does not embed ${file}`);
  return bytes;
});

export { handler, ProviderWorker } from './provider-worker.js';
// For the bundle test, which runs a job through the bundled worker on a store in memory.
export { JobStore } from '../repo/transmissions.js';
export { memoryWorkerArtifacts } from '../provider-artifacts.js';
export { liveHandler, receiptHandler } from '../sdi/lambda.js';
