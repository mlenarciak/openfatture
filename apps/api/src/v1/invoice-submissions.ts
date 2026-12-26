import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  amountSchema, civilDateSchema, decimalToUnits, isCivilDate, isInvoiceRegimeAllowed, operationRegimes, todayInRome,
} from '@openfatture/domain';
import type { FatturapaWorker, FileBody, FileInspection } from '@openfatture/fatturapa-worker/contract';
import { importedNumber } from './numbering-history.js';
import { counterKey, counterSchema, keys, type Storage } from '../repo/index.js';
import type { Locale } from './errors/catalog.js';
import { conflict, rejection } from './submission-read.js';
import { trialId } from './submission-schemas.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ProblemError } from './errors/problem.js';
import { digest, fileFields, fileRoute, inspectSource, oneFile, schemaSelection, sha256 } from './invoice-files.js';
import { findSeries, presentSeries } from './numbering.js';
import { json, problemResponses } from './schemas.js';

const problem = z.enum([
  'signed_envelope', 'zip', 'invalid_xml', 'xml_signature', 'unsupported_format', 'multiple_bodies', 'inspection_limit',
  'validation_failed', 'test_marker', 'unsupported_issuer_role', 'issuer_mismatch', 'tax_regime_mismatch',
  'unsupported_document_type', 'unsupported_currency', 'unsupported_buyer', 'unsupported_tax_rows',
  'missing_totals', 'totals_require_review', 'invalid_date', 'future_date', 'date_rollback',
  'series_not_found', 'year_not_open', 'number_mismatch', 'number_taken', 'expected_date_mismatch', 'expected_number_mismatch',
  'expected_buyer_mismatch', 'expected_total_mismatch', 'source_changed', 'review_changed', 'filing_unverified', 'already_submitted',
]);
type Finding = z.output<typeof problem>;
const expected = z.strictObject({
  number: z.string().min(1).max(20).optional(), date: civilDateSchema.optional(), document_total: amountSchema.optional(),
  buyer_vat_number: z.string().regex(/^[0-9]{11}$/).optional(), source_sha256: digest.optional(), review_sha256: digest.optional(),
});
const input = z.strictObject({
  corrects: trialId.optional().describe('Test ERP files only. Identify the latest rejected simulation to compare a correction under its held number.'),
  ...fileFields, series: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,9}$/).optional().describe('Case-sensitive series code. Defaults to the company’s default register.'),
  filing_status: z.enum(['not_submitted', 'submitted', 'unverified']).default('unverified')
    .describe('The caller’s external-provider check. OpenFatture cannot infer filing from a bare XML file.'),
  expected: expected.optional().describe('Compare with an independent ERP snapshot or a previous review.'),
}).refine(oneFile, { message: 'exactly_one_of_xml' }).meta({
  id: 'InvoiceSubmissionPreviewRequest', oneOf: [{ required: ['xml'] }, { required: ['xml_base64'] }],
  examples: [{ series: 'FV', filing_status: 'unverified', xml: '<FatturaElettronica versione="FPR12"/>' }],
});

const party = z.object({
  vat_country: z.string().nullable(), vat_number: z.string().nullable(), tax_code: z.string().nullable(),
  country: z.string().nullable(), name: z.string().nullable(),
});
const amount = z.string().nullable();
const body = z.object({
  index: z.int().positive(), document_type: z.string().nullable(), currency: z.string().nullable(), date: z.string().nullable(),
  number: z.string().nullable(), document_total: amount, summary_total: amount, taxable: amount, tax: amount, payable: amount,
  due_date: z.string().nullable(), attachment_count: z.int().nonnegative(),
});
const result = z.object({
  object: z.literal('invoice_submission_preview'), company: z.string(), livemode: z.boolean(), profile_version: z.int().positive(),
  matches: z.boolean().describe('No difference or unsupported case found in this comparison. Never an authorization to transmit.'),
  dispatch_allowed: z.literal(false), number_reserved: z.literal(false), transformation: z.literal('none'),
  corrects: trialId.nullable(), test_marker: z.boolean(),
  numbering_authority: z.enum(['openfatture', 'erp']), filing_status: z.enum(['not_submitted', 'submitted', 'unverified']),
  source_sha256: digest, bytes: z.int().positive(), review_sha256: digest,
  reviewed_on: civilDateSchema, schemas: z.array(z.string()), valid: z.boolean(), issue_codes: z.array(z.string()),
  findings: z.array(problem), format: z.string().nullable(), transmitter: z.string().nullable(), tax_regime: z.string().nullable(),
  supplier: party.nullable(), buyer: party.nullable(), recipient_code: z.string().nullable(), body_count: z.int().nonnegative(),
  documents: z.array(body), series: z.string().nullable(), next_number: z.string().nullable(), last_date: civilDateSchema.nullable(),
}).meta({ id: 'InvoiceSubmissionPreview', examples: [{
  object: 'invoice_submission_preview', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, profile_version: 1,
  matches: false, corrects: null, test_marker: false, dispatch_allowed: false, number_reserved: false, transformation: 'none', numbering_authority: 'openfatture',
  filing_status: 'unverified', source_sha256: '0'.repeat(64), review_sha256: '1'.repeat(64), bytes: 42, reviewed_on: '2026-12-01',
  schemas: ['fatturapa-1.2.3'], valid: false, issue_codes: ['00200'], findings: ['validation_failed', 'filing_unverified'],
  format: 'FPR12', transmitter: null, tax_regime: null, supplier: null, buyer: null, recipient_code: null, body_count: 0,
  documents: [], series: 'FV', next_number: null, last_date: null,
}] });

function checkTotals(source: FileInspection, doc: FileBody, issues: Set<Finding>) {
  if (doc.document_total === null || doc.summary_total === null) issues.add('missing_totals');
  else if (doc.has_discount || decimalToUnits(doc.summary_total, 'amount') + decimalToUnits(doc.rounding ?? '0.00', 'amount')
      !== decimalToUnits(doc.document_total, 'amount')) issues.add('totals_require_review');
  // Do not infer the travel/insurance activity from a free-text line or the number format.
  const allowed = source.tax_regime === 'RF11' ? ['N5', 'N2.2', 'N3.6', 'N1'] : source.tax_regime === 'RF18' ? ['N4']
    : source.tax_regime === 'RF19' ? ['N2.2', 'N2.1', 'N1'] : undefined;
  if (allowed && doc.tax_rows.some(row => !allowed.includes(row.nature ?? '') || !/^0+(?:\.0+)?$/.test(row.rate ?? ''))) {
    issues.add('unsupported_tax_rows');
  }
}

export function previewSubmissionRoutes(app: FastifyInstance, storage: Storage, worker: FatturapaWorker | undefined, now: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.post('/invoice_submissions/preview', {
    ...fileRoute,
    schema: {
      operationId: 'previewInvoiceSubmission', summary: 'Compare an externally numbered XML invoice', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Confronta una fattura XML numerata dal gestionale' } },
      description: 'Read-only comparison for unsigned single-body FPR12 domestic TD01 invoices. Use invoice_submissions:read with invoice read access. Returns machine-readable findings even for unsupported inputs. This never stores files, takes a number or submits an invoice. Compare the returned review digest again after any change.',
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }], 'x-openfatture-scopes': ['invoices:read', 'invoice_submissions:read'],
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      body: input, response: { 200: json('Comparison only, no receipt or fiscal action.', result), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await companyAccess(request, storage.repository);
    requirePermission(access.subject, 'invoices.read');
    requirePermission(access.subject, 'invoice_submissions.preview');
    if (access.subject.kind === 'key' && access.subject.scopes === null) throw new ProblemError('permission_denied');
    reply.header('Cache-Control', 'private, no-store');
    return (await compareSubmission(storage, worker, access, request.body, now(), request.locale!)).review;
  });
}

/** Read-only, shared by interactive comparison and sandbox commit. The latter must repeat the whole evaluation. */
export async function compareSubmission(storage: Storage, worker: FatturapaWorker | undefined, access: CompanyAccess,
  data: z.output<typeof input>, stamp: Date, locale: Locale) {
  const { scope } = access;
  const { expected, series, filing_status, corrects } = data;
  const previous = corrects ? await rejection(storage, access, corrects) : undefined;
  const selection = schemaSelection(undefined, scope.mode === 'test' ? 'sandbox' : access.company.live_adapter ?? 'manual',
    'FPR12', () => stamp, locale);
  const analysis = await inspectSource(worker, data, selection);
  const { source_sha256, bytes, valid, issue_codes, inspection: file, container } = analysis;
  const [profile, register] = await Promise.all([
    storage.repository.profile(scope), findSeries(storage, scope, series),
  ]);
  if (!profile) throw new ProblemError('service_unavailable');
  const findings = new Set<Finding>();
  const reviewed_on = todayInRome(stamp);
  if (container) findings.add(container);
  else if (!file) findings.add('invalid_xml');
  if (!valid) findings.add('validation_failed');
  if (expected?.source_sha256 && expected.source_sha256 !== source_sha256) findings.add('source_changed');
  if (filing_status !== 'not_submitted') findings.add(filing_status === 'submitted' ? 'already_submitted' : 'filing_unverified');
  if (!register) findings.add('series_not_found');
  let counter: ReturnType<typeof presentSeries> | undefined;
  let read: z.output<typeof counterSchema> | undefined;
  if (file) {
    if (file.signed) findings.add('xml_signature');
    if (file.root !== 'FatturaElettronica' || file.format !== 'FPR12') findings.add('unsupported_format');
    if (file.body_count !== 1) findings.add(file.body_count > 1 ? 'multiple_bodies' : 'invalid_xml');
    if (file.truncated) findings.add('inspection_limit');
    if (scope.mode === 'live' && file.test_marker) findings.add('test_marker');
    if (file.issuer_role) findings.add('unsupported_issuer_role');
    const issuer = profile.profile.identity;
    if (file.supplier.vat_country !== 'IT' || file.supplier.country !== 'IT' || file.supplier.vat_number !== issuer.vat_number ||
      (file.supplier.tax_code !== null && file.supplier.tax_code !== issuer.tax_code)) findings.add('issuer_mismatch');
    const operation = operationRegimes.find(name => name === file.tax_regime);
    if (!file.tax_regime || !isInvoiceRegimeAllowed(profile.profile, {
      tax_regime: file.tax_regime, ...(operation ? { operation_regime: operation } : {}),
    })) findings.add('tax_regime_mismatch');
    if (file.buyer.country !== 'IT' || (file.buyer.vat_number && file.buyer.vat_country !== 'IT') ||
        (!file.buyer.tax_code && !file.buyer.vat_number) || file.buyer.vat_number === issuer.vat_number) findings.add('unsupported_buyer');
    if (expected?.buyer_vat_number && expected.buyer_vat_number !== file.buyer.vat_number) findings.add('expected_buyer_mismatch');
    const doc = file.body_count === 1 ? file.bodies[0] : undefined;
    if (doc) {
      if (doc.document_type !== 'TD01') findings.add('unsupported_document_type');
      if (doc.currency !== 'EUR') findings.add('unsupported_currency');
      checkTotals(file, doc, findings);
      if (expected?.document_total !== undefined && (!doc.document_total ||
        decimalToUnits(expected.document_total, 'amount') !== decimalToUnits(doc.document_total, 'amount'))) findings.add('expected_total_mismatch');
      if (expected?.date && expected.date !== doc.date) findings.add('expected_date_mismatch');
      if (expected?.number && expected.number !== doc.number) findings.add('expected_number_mismatch');
      if (!isCivilDate(doc.date) || doc.date < '2000-01-01' || doc.date > '2999-12-31') findings.add('invalid_date');
      else {
        if (doc.date > reviewed_on) findings.add('future_date');
        const year = Number(doc.date.slice(0, 4));
        if (doc.number && await storage.repository.read(scope, importedNumber(scope, issuer.vat_number, year, doc.number))) findings.add('number_taken');
        if (register) {
          const row = await storage.repository.read(scope, counterKey(scope, register.id, year));
          const first = Number(todayInRome(new Date(access.company.created)).slice(0, 4));
          read = row && counterSchema.parse(row);
          counter = presentSeries(scope, register, year, read, first);
          if (!previous && !counter.next_number) findings.add('year_not_open');
          if (previous && (previous.series_id !== register.id || register.numbering_authority !== 'erp' ||
              previous.date !== doc.date || previous.supplier_vat_number !== issuer.vat_number ||
              previous.buyer_vat_number !== file.buyer.vat_number || !read || read.next <= previous.sequence ||
              read.opening_pending || read.opening_id)) throw conflict();
          if (doc.number !== (previous?.number ?? counter.next_number)) findings.add('number_mismatch');
          if ((!previous && counter.last_date && doc.date < counter.last_date) || (counter.not_before && doc.date < counter.not_before)) findings.add('date_rollback');
          const written = Number(doc.number?.split('/')[0]);
          if (Number.isSafeInteger(written) && written > 0 && written < 1_000_000_000) {
            const held = await storage.repository.read(scope, keys.numberGuard(scope, register.id, year, written));
            if (previous ? held?.owner !== previous.first_attempt : !!held) findings.add('number_taken');
          }
        }
      }
    }
  }
  const numbering_authority = register?.numbering_authority ?? 'openfatture';
  const review_sha256 = sha256(JSON.stringify([
    'submission-review-v1', scope.account, scope.company, scope.mode, profile.version, source_sha256, filing_status,
    register?.id, register?.version, counter?.next_number, counter?.last_date, counter?.not_before,
    reviewed_on, selection.schemas, 'none', numbering_authority,
    ...(previous ? [previous.id, previous.simulation_sha256] : []),
  ]));
  if (expected?.review_sha256 && expected.review_sha256 !== review_sha256) findings.add('review_changed');
  const review = result.parse({
    corrects: previous?.id ?? null, test_marker: file?.test_marker ?? false,
    object: 'invoice_submission_preview', company: scope.company, livemode: scope.mode === 'live', profile_version: profile.version,
    matches: findings.size === 0, dispatch_allowed: false, number_reserved: false, transformation: 'none', numbering_authority,
    filing_status, source_sha256, bytes, review_sha256, reviewed_on, schemas: selection.schemas, valid, issue_codes, findings: [...findings],
    format: file?.format ?? null, transmitter: file?.transmitter ?? null, supplier: file?.supplier ?? null, buyer: file?.buyer ?? null,
    tax_regime: file?.tax_regime ?? null, recipient_code: file?.recipient_code ?? null, body_count: file?.body_count ?? 0,
    documents: file?.bodies ?? [], series: register?.code ?? null, next_number: counter?.next_number ?? null, last_date: counter?.last_date ?? null,
  });
  return { review, register, counter, read, previous };
}
