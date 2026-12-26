import { z } from 'zod';
import { amountSchema, civilDateSchema, invoiceInputSchema, itBusinessSchema, type Invoice } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import type { ArtifactStore } from '../artifacts.js';
import { documentOf, keys, type InvoiceRecord, type Repository, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { cents } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { changed } from './historical-credit-evidence.js';
import { transition } from './historical-credit-pool.js';
import type { Proof, Review } from './historical-credit-schema.js';
import { fenceHistory, latestReview } from './historical-credit-store.js';
import type { HistoryEntry } from './history-schema.js';
import { head, readEvidence, readImport } from './history-store.js';
import { digest } from './invoice-files.js';
import { checksum } from './numbering-report.js';

const fields = invoiceInputSchema.shape;
export const historicalRequest = z.strictObject({
  review_sha256: digest, customer: itBusinessSchema, lines: fields.lines,
  date: civilDateSchema, series: fields.series, client_reference_id: fields.client_reference_id, notes: fields.notes,
  expected_total: amountSchema, buyer_and_reason_checked: z.literal(true),
}).meta({ id: 'HistoricalCreditRequest', description: 'Draft a TD04 against a reviewed domestic RF01 import. Enter a checked inline buyer, positive lines, explicit VAT, correction date and gross amount. Use the latest approval digest.' });

const link = (original: Proof) => ({ number: original.number, date: original.date, sdi_id: original.sdi_id });
export async function historicalInput(repo: Repository, scope: TenantScope, id: string, body: z.output<typeof historicalRequest>) {
  const { review_sha256, buyer_and_reason_checked: _confirmation, ...rest } = body;
  const source = await readImport(repo, scope, id);
  const hash = source.files[0]?.sha256;
  if (!hash) throw changed();
  const decision = await latestReview(repo, scope, hash);
  if (!decision || decision.action !== 'approve' || decision.source !== id ||
      decision.record_sha256 !== review_sha256 || !/^\d{1,18}$/.test(decision.original.sdi_id)) throw changed();
  return {
    raw: { ...rest, type: 'credit_note', document_type: 'TD04', related_document: link(decision.original) },
    origin: { id, sha256: hash, review_sha256 },
  };
}

/** The approved reference and buyer are derived from the exact holder of the original.
 * Delivery details come from a fresh manual check. Never look up or change a saved customer. */
function verifyDocument(document: Invoice, source: HistoryEntry, decision: Review) {
  const party = document.customer_details;
  const issued = source.buyer;
  const invalid = () => new ProblemError('validation_failed');
  if (document.type !== 'credit_note' || document.document_type !== 'TD04' || document.tax_regime !== 'RF01' ||
      document.operation_regime || !document.related_document || checksum(document.related_document) !== checksum(link(decision.original)) ||
      document.date < decision.original.date || document.stamp_duty.applies || document.withholding_taxes.length ||
      document.social_security.length || document.payment || document.fatturapa_overrides || document.references ||
      document.altri_dati_gestionali?.length || document.sdi_blocked || document.date_source !== 'input' ||
      document.lines.some(v => v.derived || v.withholding || v.kind !== 'standard' || v.discounts?.length ||
        v.vat_source !== 'input' || cents(v.amount) <= 0n) ||
      document.vat_summary.some(v => v.nature || (v.esigibilita && v.esigibilita !== 'I'))) throw invalid();
  if (typeof document.customer === 'string' || party.type !== 'it_business' || !issued ||
      party.vat_number !== issued.vat_number || (party.tax_code ?? null) !== issued.tax_code ||
      party.name.trim().normalize('NFC') !== issued.name?.trim().normalize('NFC')) throw invalid();
}

async function evidence(repo: Repository, scope: TenantScope, artifacts: ArtifactStore, item: Proof) {
  const entry = await readImport(repo, scope, item.source);
  const original = entry.files[0];
  const receipt = entry.files.find(file => file.kind === 'notice');
  if (entry.sdi_id !== item.sdi_id || !original || !receipt || original.sha256 !== item.original_sha256 ||
      receipt.sha256 !== item.receipt_sha256) throw changed();
  await Promise.all([original, receipt].map(file => readEvidence(scope, artifacts, file)));
  return entry;
}

type Step = 'create' | 'patch' | 'finalize' | 'send' | 'export';
export async function guardHistorical(repo: Repository, artifacts: ArtifactStore, scope: TenantScope, unit: UnitOfWork,
  before: InvoiceRecord | undefined, after: InvoiceRecord, profileVersion: number, step: Step) {
  const origin = after.origin_import;
  if (!origin) return;
  const [approval, history] = await Promise.all([latestReview(repo, scope, origin.sha256), head(repo, scope)]);
  if (!approval || approval.action !== 'approve' || approval.profile_version !== profileVersion ||
      approval.history_entries !== history.entries || approval.history_sha256 !== history.root_sha256 ||
      (step === 'create' && (approval.record_sha256 !== origin.review_sha256 || approval.source !== origin.id))) throw changed();
  // A renewed decision on the very same file may restore an existing numbered draft. Each
  // revision retains its predecessor's exact bytes. Keep the creation decision on the invoice.
  const source = await evidence(repo, scope, artifacts, approval.original);
  verifyDocument(documentOf(after), source, approval);
  for (const prior of approval.prior_credits) await evidence(repo, scope, artifacts, prior);
  if (step === 'create' || step === 'patch' || step === 'export') {
    unit.check(keys.profile(scope), when.eq('version', profileVersion), 'version');
  }
  unit.check(keys.historicalCreditHead(scope, origin.sha256), when.and(when.eq('sequence', approval.sequence),
    when.eq('sha256', approval.record_sha256)), 'version');
  fenceHistory(unit, scope, approval);
  await transition(repo, unit, scope, before, after, approval.available_after_imports, step === 'send' || step === 'export');
  return approval.record_sha256;
}
