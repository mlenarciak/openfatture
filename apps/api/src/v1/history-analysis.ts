import { decimalToUnits, isCivilDate } from '@openfatture/domain';
import type { FatturapaWorker, FileBody, FileInspection } from '@openfatture/fatturapa-worker/contract';
import { MAX_EVIDENCE_BYTES } from '../artifacts.js';
import { type CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { historyBody, type Evidence, type HistoryIssue, type ImportRequest } from './history-schema.js';
import { inspectSource, schemaSelection, sha256 } from './invoice-files.js';

export function historyProblem(locale: Locale, pointer: string, code: string, en: string, it: string): never {
  throw new ProblemError('validation_failed', { errors: [{ pointer, code: 'history.' + code, detail: locale === 'it' ? it : en }] });
}
export function collectFiles(input: ImportRequest, locale: Locale) {
  const sources = [{ kind: 'original' as const, file_name: input.file_name, content_base64: input.content_base64, sha256: input.sha256, attempt: undefined },
    ...input.evidence];
  const refs = new Set(input.attempts.map(row => row.reference));
  if (refs.size !== input.attempts.length || input.evidence.some(file => file.attempt && !refs.has(file.attempt))) {
    historyProblem(locale, '/attempts', 'attempt_reference', 'Use each attempt reference once and link files only to listed attempts.', 'Usa ogni riferimento una volta e collega i file solo ai tentativi elencati.');
  }
  if (new Set(input.expected.map(row => row.body_index)).size !== input.expected.length) {
    historyProblem(locale, '/expected', 'body_index', 'Use one register entry per body index.', 'Usa una registrazione per ogni indice di corpo.');
  }
  if (input.evidence.filter(file => file.kind === 'extracted_xml').length > 1) throw new ProblemError('validation_failed');
  const files: Evidence[] = [];
  const blobs = new Map<string, Buffer>();
  let total = 0;
  for (const [index, source] of sources.entries()) {
    const bytes = Buffer.from(source.content_base64, 'base64');
    total += bytes.length;
    if (total > MAX_EVIDENCE_BYTES) throw new ProblemError('payload_too_large');
    const hash = sha256(bytes);
    if (!bytes.length || bytes.toString('base64') !== source.content_base64 || (source.sha256 && hash !== source.sha256)) {
      historyProblem(locale, index ? '/evidence/' + (index - 1) : '/content_base64', 'digest', 'Check the base64 data and original digest.', 'Verifica i dati base64 e l’impronta dell’originale.');
    }
    blobs.set(hash, bytes);
    files.push({ index, kind: source.kind, file_name: source.file_name, bytes: bytes.length, sha256: hash, attempt: source.attempt ?? null });
  }
  // Normalize optional pins. Digest keys do not depend on transport encoding, key order or the time of a retry.
  const signature = sha256(canonical({
    source: input.source, reference: input.reference, direction: input.direction, company_vat_number: input.company_vat_number,
    sdi_id: input.sdi_id ?? null, files, attempts: input.attempts, expected: input.expected, revises: input.revises ?? null,
  }));
  return { files, blobs, signature };
}

function checkRegister(input: ImportRequest, file: FileInspection, doc: FileBody, issues: Set<HistoryIssue>) {
  const match = input.expected.find(row => row.body_index === doc.index);
  if (!match) issues.add('missing_register_check');
  else if (match.number !== doc.number || match.date !== doc.date || !doc.document_total ||
    decimalToUnits(match.document_total, 'amount') !== decimalToUnits(doc.document_total, 'amount') ||
    (match.currency && match.currency !== doc.currency) || (match.document_type && match.document_type !== doc.document_type) ||
    (match.supplier_vat && match.supplier_vat !== file.supplier.vat_number) || (match.buyer_vat && match.buyer_vat !== file.buyer.vat_number)) {
    issues.add('register_difference');
  }
  if (!doc.document_total || !doc.summary_total || doc.has_discount ||
      decimalToUnits(doc.document_total, 'amount') !== decimalToUnits(doc.summary_total, 'amount') + decimalToUnits(doc.rounding ?? '0.00', 'amount')) {
    issues.add('totals_require_review');
  }
  if (doc.document_type === 'TD04' || doc.document_type === 'TD08') issues.add('credit_requires_reconciliation');
}

function checkClaims(input: ImportRequest, files: Evidence[], issues: Set<HistoryIssue>) {
  if (!input.sdi_id) issues.add('missing_sdi_id');
  if (input.direction === 'inbound') {
    if (!files.some(f => f.kind === 'metadata')) issues.add('missing_metadata');
  } else {
    if (!files.some(f => f.kind === 'notice')) issues.add('missing_notice');
    if (!input.attempts.length) issues.add('missing_attempts');
    const last = input.attempts.at(-1);
    if (!last || !['rejected', 'delivered', 'not_delivered'].includes(last.status)) issues.add('unknown_outcome');
    if ((last?.sdi_id && input.sdi_id && input.sdi_id !== last.sdi_id) ||
        (last?.file_sha256 && last.file_sha256 !== files[0]!.sha256)) issues.add('conflicting_claim');
    if (input.attempts.slice(0, -1).some(a => a.status !== 'failed' && a.status !== 'rejected')) issues.add('conflicting_claim');
  }
  for (const row of input.attempts) {
    if (row.status === 'rejected') issues.add('rejected_attempt');
    if (!row.file_sha256 || !files.some(f => f.sha256 === row.file_sha256 && (f.kind === 'original' || f.kind === 'attempt_original'))) {
      issues.add('missing_attempt_original');
    }
    if (!row.sdi_id || !files.some(f => f.kind === 'notice' && f.attempt === row.reference)) issues.add('incomplete_attempt_evidence');
  }
}

/** Review data only. Even a clean comparison cannot supply an SdI outcome, a payable, or authority to issue a credit. */
export async function inspectHistory(access: CompanyAccess, input: ImportRequest, files: Evidence[],
  worker: FatturapaWorker | undefined, now: Date, locale: Locale) {
  const selection = schemaSelection(undefined, access.mode === 'test' ? 'sandbox' : access.company.live_adapter ?? 'manual',
    'FPR12', () => now, locale);
  const original = await inspectSource(worker, { xml_base64: input.content_base64 }, selection);
  const copy = input.evidence.find(file => file.kind === 'extracted_xml');
  if (copy && !original.container) throw new ProblemError('validation_failed');
  const check = copy ? await inspectSource(worker, { xml_base64: copy.content_base64 }, selection) : original;
  const file = check.inspection;
  const issues = new Set<HistoryIssue>();
  if (original.container) issues.add(original.container);
  if (copy) issues.add('extracted_copy');
  if (file?.signed) issues.add('xml_signature');
  if (file?.truncated) issues.add('inspection_limit');
  if (file?.test_marker && access.mode === 'live') issues.add('test_marker');
  if (file?.issuer_role) issues.add('issuer_role');
  if (file && (file.root !== 'FatturaElettronica' || file.format !== 'FPR12')) issues.add('unsupported_format');
  if (file && file.body_count > 1) issues.add('multiple_bodies');
  const party = input.direction === 'outbound' ? file?.supplier : file?.buyer;
  const other = input.direction === 'outbound' ? file?.buyer : file?.supplier;
  if (party?.vat_number && (party.vat_number !== input.company_vat_number || party.vat_country !== 'IT')) {
    historyProblem(locale, '/content_base64', 'wrong_business', 'The original identifies a different business for this direction.', 'Per questa direzione il file indica un’altra attività.');
  }
  if (!party?.vat_number || !file?.body_count || original.container) {
    if (!input.allow_unreadable) historyProblem(locale, '/allow_unreadable', 'manual_check',
      'Check the original and company before retaining an unreadable or wrapped file for review.',
      'Verifica originale e attività prima di acquisire un file illeggibile o in busta per il controllo.');
    issues.add('unverified_identity');
  }
  if (!other?.vat_number && !other?.tax_code) issues.add('missing_counterparty');
  if (!file?.body_count) issues.add('unreadable');
  if (!check.valid) issues.add('validation_failed');
  checkClaims(input, files, issues);
  if (input.expected.some(row => row.body_index > (file?.body_count ?? 0))) issues.add('register_difference');
  const documents = file?.bodies.map(doc => {
    checkRegister(input, file, doc, issues);
    return historyBody.parse({ ...doc, duplicate_of: null });
  }) ?? [];
  const identifiers = documents.map(doc => {
    const seller = file?.supplier;
    if (!seller || !(seller.vat_number || seller.tax_code) || !doc.number || !isCivilDate(doc.date)) return null;
    return sha256(canonical([input.direction, seller.vat_country, seller.vat_number ?? seller.tax_code,
      doc.date.slice(0, 4), doc.number.trim().normalize('NFC')]));
  });
  return { issues, identifiers, details: {
    documents, valid: !original.container && original.valid, issue_codes: check.issue_codes.slice(0, 100),
    supplier: file?.supplier ?? null, buyer: file?.buyer ?? null, body_count: file?.body_count ?? 0, format: file?.format ?? null,
  } };
}
