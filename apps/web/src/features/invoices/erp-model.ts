import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { byteDigest, checksum } from '@/lib/checksum';
import type { Commercial, Operator } from './commercial-workspace';
import { base64File, MAX_SOURCE_BYTES } from './read-file';

type Models = components['schemas'];
export type Review = Models['InvoiceSubmissionPreview'];
export type Trial = Models['InvoiceSubmissionSimulation'];
type Expected = Models['InvoiceSubmissionSimulationRequest']['expected'];
export type Choice = Trial['outcome'];
export const outcomes: readonly Choice[] = ['NS', 'RC', 'MC'];
const root = '/v1/test_helpers/invoice_submissions';
const resource = '/v1/test_helpers/invoice_submissions/{id}';
const filePath = '/v1/test_helpers/invoice_submissions/{id}/file';
const invalid = () => new LocalizedError('erpTrial.changed');
const isId = (id: string) => /^ers_[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
const hash = (value: string) => /^[0-9a-f]{64}$/.test(value);
export const validReference = (text: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/.test(text);
const vat = (text: string | null | undefined): text is string => !!text && /^\d{11}$/.test(text);
const money = (s?: string | null): s is string => !!s && /^\d{1,12}\.\d{2}$/.test(s);
const validSeries = (s: string) => /^[A-Z0-9][A-Z0-9_-]{0,9}$/.test(s) && s !== 'FV';

export function approvedTerms(report: Review, previous?: Trial): Expected | undefined {
  const doc = report.documents[0];
  const buyer = report.buyer?.vat_number;
  if (report.livemode !== false || report.valid !== true || report.matches !== true || report.test_marker !== true ||
      report.numbering_authority !== 'erp' || !report.series || !validSeries(report.series) || report.dispatch_allowed !== false ||
      report.number_reserved !== false || report.transformation !== 'none' || report.filing_status !== 'not_submitted' ||
      report.findings.length || !hash(report.review_sha256) || !hash(report.source_sha256) || report.format !== 'FPR12' ||
      report.body_count !== 1 || report.documents.length !== 1 || doc?.document_type !== 'TD01' || doc.currency !== 'EUR' ||
      !doc.number || !doc.date || !money(doc.document_total) || !vat(buyer) || !vat(report.supplier?.vat_number) ||
      report.corrects !== (previous?.id ?? null) || doc.number !== (previous?.number ?? report.next_number) ||
      (previous && (previous.outcome !== 'NS' || previous.company !== report.company || previous.series !== report.series ||
        previous.date !== doc.date || previous.buyer_vat_number !== buyer || previous.supplier_vat_number !== report.supplier.vat_number ||
        previous.source_sha256 === report.source_sha256))) return;
  return { source_sha256: report.source_sha256, review_sha256: report.review_sha256, number: doc.number,
    date: doc.date, buyer_vat_number: buyer, document_total: doc.document_total };
}

export async function inspectTrial(company: string, trial: Trial) {
  const { simulation_sha256, ...terms } = trial;
  if (trial.object !== 'invoice_submission_simulation' || trial.company !== company || trial.livemode !== false ||
      trial.dispatch_allowed !== false || trial.simulated !== true || trial.test_marker !== true ||
      !isId(trial.id) || !isId(trial.first_attempt) || !validReference(trial.client_reference_id) ||
      trial.numbering_authority !== 'erp' || !validSeries(trial.series) || !outcomes.includes(trial.outcome) ||
      !Number.isSafeInteger(trial.attempt) || trial.attempt < 1 ||
      (trial.attempt === 1 ? trial.first_attempt !== trial.id || trial.corrects !== null :
        trial.first_attempt === trial.id || !trial.corrects || !isId(trial.corrects) || trial.corrects === trial.id) ||
      trial.transformation !== 'none' || trial.currency !== 'EUR' || trial.document_type !== 'TD01' ||
      !/^\d{1,9}\/[A-Z0-9_-]{1,10}$/.test(trial.number) || trial.number.split('/')[1] !== trial.series ||
      Number(trial.number.split('/')[0]) !== trial.sequence || trial.year !== Number(trial.date.slice(0, 4)) ||
      !money(trial.document_total) || !vat(trial.buyer_vat_number) || !vat(trial.supplier_vat_number) ||
      !Number.isSafeInteger(trial.bytes) || trial.bytes < 1 || trial.bytes > MAX_SOURCE_BYTES ||
      !hash(trial.review_sha256) || !hash(trial.source_sha256) || trial.source_sha256 !== trial.simulated_file_sha256 ||
      simulation_sha256 !== await checksum(terms)) throw invalid();
  return trial;
}

function sandbox(workspace: Commercial) {
  if (workspace.live || !workspace.rights.compare) throw invalid();
}
export async function loadPage(workspace: Commercial, signal: AbortSignal, cursor?: string) {
  sandbox(workspace);
  const owner = await workspace.operator(signal);
  const page = await unwrap(workspace.api.GET(root, { signal, params: { query: { cursor, limit: 6 } } }));
  if (page.object !== 'list' || page.data.length > 6 || new Set(page.data.map(r => r.id)).size !== page.data.length ||
      !!page.next_cursor !== page.has_more || (cursor && page.next_cursor === cursor)) throw invalid();
  await Promise.all(page.data.map(row => inspectTrial(workspace.company, row)));
  return { page, owner };
}

export async function downloadTrial(workspace: Commercial, owner: Operator, row: Trial, signal: AbortSignal) {
  sandbox(workspace);
  await inspectTrial(workspace.company, row);
  await workspace.operator(signal, owner);
  const file = await unwrap(workspace.api.GET(filePath, { signal, redirect: 'error', params: { path: { id: row.id } } }));
  if (file.object !== 'invoice_submission_file' || file.livemode !== false || file.company !== row.company || file.id !== row.id ||
      file.bytes !== row.bytes || file.source_sha256 !== row.source_sha256 || file.simulated_file_sha256 !== row.source_sha256 ||
      file.content_base64.length !== 4 * Math.ceil(file.bytes / 3)) throw invalid();
  const raw = atob(file.content_base64);
  if (btoa(raw) !== file.content_base64 || raw.length !== row.bytes) throw invalid();
  const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
  if (await byteDigest(bytes) !== row.source_sha256) throw invalid();
  return { blob: new Blob([bytes], { type: 'application/xml' }), name: 'TEST-' + row.id + '.xml' };
}

export type Selection = { file: File; review: Review; owner: Operator; previous?: Trial };
export async function rehearse(workspace: Commercial, selection: Selection, reference: string, outcome: Choice, signal: AbortSignal) {
  sandbox(workspace);
  const { file, review, previous, owner } = selection;
  const expected = approvedTerms(review, previous);
  if (!workspace.rights.issue || !expected || workspace.company !== review.company || !review.series ||
      !outcomes.includes(outcome) || !validReference(reference) || (previous && reference !== previous.client_reference_id) ||
      file.size !== review.bytes || file.size > MAX_SOURCE_BYTES || await byteDigest(await file.arrayBuffer()) !== expected.source_sha256) throw invalid();
  const xml_base64 = await base64File(file, signal);
  await workspace.operator(signal, owner);
  signal.throwIfAborted();
  const row = await inspectTrial(workspace.company, await unwrap(workspace.api.POST(root, { signal, body: {
    xml_base64, series: review.series, expected, filing_status: 'not_submitted', outcome,
    client_reference_id: reference, ...(previous && { corrects: previous.id }),
  } })));
  if (row.review_sha256 !== review.review_sha256 || row.outcome !== outcome || row.series !== review.series ||
      row.profile_version !== review.profile_version || row.bytes !== review.bytes || row.client_reference_id !== reference ||
      row.actor.type !== 'user' || row.actor.id !== owner.subject || row.corrects !== review.corrects ||
      row.first_attempt !== (previous?.first_attempt ?? row.id) || row.attempt !== (previous?.attempt ?? 0) + 1 ||
      row.supplier_vat_number !== review.supplier?.vat_number || row.buyer_vat_number !== expected.buyer_vat_number ||
      row.date !== expected.date || row.document_total !== expected.document_total || row.number !== expected.number ||
      row.source_sha256 !== expected.source_sha256) throw invalid();
  const saved = await unwrap(workspace.api.GET(resource, { signal, params: { path: { id: row.id } } }));
  if ((await inspectTrial(workspace.company, saved)).simulation_sha256 !== row.simulation_sha256) throw invalid();
  return row;
}
