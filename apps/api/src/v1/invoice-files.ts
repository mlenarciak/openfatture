import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FatturapaWorker, FileInspection } from '@openfatture/fatturapa-worker/contract';
import { credentialKey, FATTURAPA_BODY_LIMIT, FATTURAPA_RATE_LIMIT, schemaSelection, type Selection } from './fatturapa.js';
import { callWorker } from './worker.js';
import { ProblemError } from './errors/problem.js';

export const fileRoute = { bodyLimit: FATTURAPA_BODY_LIMIT, config: { rateLimit: { ...FATTURAPA_RATE_LIMIT, keyGenerator: credentialKey } } };
export const fileFields = {
  xml: z.string().min(1).optional().describe('UTF-8 XML. Use xml_base64 to preserve original file bytes in other encodings.'),
  xml_base64: z.base64().min(4).optional().describe('Original file bytes in canonical RFC 4648 base64, without line breaks.'),
};
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Source = { xml?: string | undefined; xml_base64?: string | undefined };
export const oneFile = (file: Source) => (file.xml === undefined) !== (file.xml_base64 === undefined);
export const sourceBytes = (file: Source) => file.xml === undefined ? Buffer.from(file.xml_base64!, 'base64') : Buffer.from(file.xml, 'utf8');
export type SourceAnalysis = {
  inspection: FileInspection | null; container: 'zip' | 'signed_envelope' | null;
  valid: boolean; issue_codes: string[]; source_sha256: string; bytes: number;
};

/** All XML stays on the isolated FatturaPA worker. Never trust a filename to identify a container. */
export async function inspectSource(worker: FatturapaWorker | undefined, source: Source, selection: Selection): Promise<SourceAnalysis> {
  const bytes = sourceBytes(source);
  if (!oneFile(source) || (source.xml !== undefined && bytes.toString('utf8') !== source.xml)
    || (source.xml_base64 !== undefined && bytes.toString('base64') !== source.xml_base64)) throw new ProblemError('validation_failed');
  const head = bytes.subarray(0, 40).toString('ascii');
  const container = bytes.subarray(0, 2).equals(Buffer.from('PK')) ? 'zip' :
    bytes[0] === 0x30 || head.startsWith('MI') || head.startsWith('-----BEGIN') ? 'signed_envelope' : null;
  const details = { source_sha256: sha256(bytes), bytes: bytes.length };
  if (container) return { ...details, container, inspection: null, valid: false, issue_codes: [] };
  const report = await callWorker(worker, {
    op: 'parse', ...(source.xml !== undefined ? { xml: source.xml } : { xml_base64: source.xml_base64! }),
    schemas: selection.schemas, reception_date: selection.reception_date,
  });
  if (!report.ok || report.op !== 'parse' || report.report.file_bytes !== bytes.length) throw new ProblemError('service_unavailable');
  return {
    ...details, container: null, inspection: report.inspection, valid: report.report.valid,
    issue_codes: [...new Set(report.report.issues.map(issue => issue.code))],
  };
}

export { schemaSelection };
