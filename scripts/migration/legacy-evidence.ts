/**
 * Offline evidence only. No account lookup, live import, authorization, numbering or submission.
 * Keep trusted review controls separate from the retiring provider's exported files.
 */
import { civilDateSchema, todayInRome } from '@openfatture/domain';
import { childAt, childrenOf, located, localName, parseXml, textAt, validateXsd } from '@openfatture/fatturapa';
import { isSandboxReceipt } from '@openfatture/providers';
import { z } from 'zod';
import { hasLateProcessingInstruction } from '../../apps/api/src/sdi/soap.js';
import {
  canonical, digest, Hold, openEvidence, requireEvidence,
  type Blocker, type LegacyFiles, type LegacySnapshot, type OpenEvidence,
} from './legacy-model.js';
import { inspectSale } from './legacy-sale.js';
import { verifyArchivedReceipt } from './legacy-signature.js';

export type { LegacyApproval, LegacyFiles, LegacyProvider, LegacyRegister, LegacySnapshot, ReceiptLog } from './legacy-model.js';
type PrivateSink = (snapshot: LegacySnapshot) => void | Promise<void>;
type Verifier = (receipt: Uint8Array, observedAt: string) => boolean | Promise<boolean>;
const humanChecks = Object.freeze(['custody', 'prior_credit_history', 'correction_basis_and_timing'] as const);
export interface LegacyReview {
  readonly status: 'hold' | 'requires_review' | 'fixture_only';
  readonly blocker?: Blocker;
  readonly remaining_reviews: typeof humanChecks;
  readonly can_issue: false;
}

const zoned = z.iso.datetime({ offset: true });
function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

function instant(value: unknown): number {
  const parsed = zoned.safeParse(value);
  requireEvidence(parsed.success, 'receipt_time');
  return Date.parse(parsed.data);
}

async function inspectReceipt(pair: OpenEvidence): Promise<LegacySnapshot['outcome']> {
  const { receipt, provider, log } = pair;
  const type = provider.receipt.type;
  const name = provider.receipt.file_name;
  const stem = provider.invoice.file_name.slice(0, -4);
  requireEvidence(name.startsWith(stem + '_' + type + '_') && name.length === stem.length + 11
    && /_\d{3}\.xml$/.test(name), 'delivery_mismatch');
  requireEvidence(!isSandboxReceipt(receipt) && !hasLateProcessingInstruction(receipt), 'invalid_receipt');
  const root = await parseXml(receipt).catch(() => { throw new Hold('invalid_receipt'); });
  const doc = located(root);
  requireEvidence(localName(root.name) === (type === 'RC' ? 'RicevutaConsegna' : 'RicevutaImpossibilitaRecapito')
    && root.attributes?.versione === '1.0' && !childAt(doc, 'RiferimentoArchivio'), 'unsupported_receipt');
  const invoiceHash = textAt(doc, 'Hash') ?? '';
  requireEvidence(/^[a-f0-9]{64}$/i.test(invoiceHash) && invoiceHash.toLowerCase() === provider.invoice.sha256, 'receipt_hash');
  requireEvidence((await validateXsd(receipt, 'receipts-b2b-1.0')).valid, 'invalid_receipt');
  const signature = childAt(doc, 'Signature');
  requireEvidence(childrenOf(doc, 'Signature').length === 1 && textAt(signature, 'SignatureValue')?.trim()
    && textAt(signature, 'KeyInfo', 'X509Data', 'X509Certificate')?.trim(), 'receipt_signer');
  const sdi = textAt(doc, 'IdentificativoSdI') ?? '';
  requireEvidence(/^\+?0*[1-9]\d{0,11}$/.test(sdi) && sdi.replace(/^\+?0*/, '') === provider.sdi_id
    && textAt(doc, 'NomeFile') === provider.invoice.file_name, 'delivery_mismatch');
  const received = instant(textAt(doc, 'DataOraRicezione'));
  const observed = instant(log.observed_at);
  requireEvidence(received === instant(provider.sdi_received_at), 'receipt_time');
  if (type === 'RC') {
    const delivered = instant(textAt(doc, 'DataOraConsegna'));
    requireEvidence(delivered >= received && delivered <= observed, 'receipt_time');
    return { delivered_at: new Date(delivered).toISOString() };
  }
  const available = civilDateSchema.safeParse(textAt(doc, 'DataMessaADisposizione'));
  requireEvidence(available.success && available.data >= todayInRome(new Date(received))
    && available.data <= todayInRome(new Date(observed)), 'receipt_time');
  return { available_on: available.data };
}

async function evaluate(
  approval: unknown, files: LegacyFiles, sink: PrivateSink | undefined, verify: Verifier, fixture: boolean,
): Promise<LegacyReview> {
  const pending = { can_issue: false, remaining_reviews: humanChecks } as const;
  try {
    const pair = openEvidence(approval, files, Date.now());
    const sale = await inspectSale(pair);
    const outcome = await inspectReceipt(pair);
    let valid: boolean;
    try { valid = await verify(Buffer.from(pair.receipt), pair.log.observed_at); }
    catch { throw new Hold('verifier_unavailable'); }
    requireEvidence(valid === true, 'receipt_signer');
    const { control, log, provider } = pair;
    requireEvidence(!control.expires_at || Date.parse(control.expires_at) > Date.now(), 'approval_expired');
    const { account, company, mode, issuer_vat, issuer_tax_code } = control.scope;
    // A replacement export, new approval or conflicting digest must not create another credit balance.
    const delivery_key = digest(canonical([account, company, mode, issuer_vat, issuer_tax_code, provider.sdi_id, 1]));
    const snapshot: LegacySnapshot = {
      object: 'historical_sale_evidence_v1', signer: fixture ? 'test_double' : 'pinned_sdi',
      delivery_key, body_index: 1,
      scope: control.scope, approval_id: control.approval_id, approval_digest: digest(canonical(control)),
      sdi_id: provider.sdi_id, invoice: provider.invoice, sale, receipt: provider.receipt,
      sdi_received_at: provider.sdi_received_at, observed_at: log.observed_at, outcome,
    };
    try { await sink?.(freezeSnapshot(snapshot)); } catch { throw new Hold('snapshot_unavailable'); }
    return { ...pending, status: fixture ? 'fixture_only' : 'requires_review' };
  } catch (error) {
    return { ...pending, status: 'hold', blocker: error instanceof Hold ? error.code : 'unverified' };
  }
}

/** The production trust root is hard-wired in SdiSignature. There is no caller-supplied verifier here. */
export function reviewLegacyOriginal(approval: unknown, files: LegacyFiles, privateSink?: PrivateSink): Promise<LegacyReview> {
  return evaluate(approval, files, privateSink, verifyArchivedReceipt, false);
}

/** Isolated contract tests only. Neither its report nor its private snapshot can claim a verified signer. */
export function exerciseLegacyFixture(approval: unknown, files: LegacyFiles, testDouble: Verifier, privateSink?: PrivateSink): Promise<LegacyReview> {
  return evaluate(approval, files, privateSink, testDouble, true);
}
