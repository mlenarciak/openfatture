import { decimalToUnits, parseLocalizedDecimal, unitsToDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { LocalizedError, type Locale } from '@/i18n';
import { checksum } from '@/lib/checksum';

type Schema = components['schemas'];
export type Sale = Schema['InvoiceImport'];
export type Basis = Schema['HistoricalCreditBasis'];
export type Review = Schema['HistoricalCreditReview'];
export type Command = Schema['HistoricalCreditReviewRequest'];
export type Draft = Schema['HistoricalCreditRequest'];
export type Band = Basis['available_after_imports'][number];
export type Receipt = NonNullable<Basis['original']>;
export const changed = () => new LocalizedError('historical.changed');
const cents = (amount: string) => decimalToUnits(amount, 'amount');
const money = (amount: bigint) => unitsToDecimal(amount, 'amount');

export function positive(text: string, locale: Locale) {
  const x = parseLocalizedDecimal(text, 'amount', locale);
  return x.ok && cents(x.value) > 0n ? x.value : undefined;
}

/** One net line per selected rate. Do not shift rounding differences to another rate. */
export function proposed(bands: Band[], values: Record<string, string>, description: string, locale: Locale) {
  const lines: Draft['lines'] = [];
  let net = 0n;
  let tax = 0n;
  for (const band of bands) {
    const text = values[band.rate]?.trim();
    if (!text) continue;
    const value = positive(text, locale);
    if (!value) return;
    const amount = cents(value);
    const vat = (amount * decimalToUnits(band.rate, 'percentage') + 5000n) / 10000n;
    if (amount > cents(band.taxable) || vat > cents(band.tax) || vat + amount > cents(band.total)) return;
    net += amount;
    tax += vat;
    lines.push({ description: description.trim(), unit_price: value, vat: { rate: band.rate } });
  }
  if (lines.length) return { lines, net: money(net), tax: money(tax), total: money(net + tax) };
}

export async function inspectReview(review: Review, sale: Sale) {
  const { record_sha256, ...rest } = review;
  if (review.company !== sale.company || review.livemode !== sale.livemode || !review.source ||
      review.original_sha256 !== sale.files[0]?.sha256 || review.original.original_sha256 !== review.original_sha256 ||
      review.external_evidence_verified !== false || review.source !== review.original.source ||
      await checksum(rest) !== record_sha256) throw changed();
}
export async function inspectBasis(value: Basis, sale: Sale, version: number) {
  if (value.company !== sale.company || value.livemode !== sale.livemode || value.source !== sale.id ||
      value.profile_version !== version || value.original_sha256 !== sale.files[0]?.sha256 || value.external_evidence_verified !== false ||
      !value.notes || !value.available_for_new_notes || (value.status === 'blocked') !== !!value.blocked_by) throw changed();
  if (value.latest) await inspectReview(value.latest, sale);
  if (value.status === 'blocked') return;
  const source = value.original;
  const row = sale.documents[0];
  if (!source || !row || row.document_type !== 'TD01' || !row.document_total || source.source !== sale.id ||
      source.sdi_id !== sale.sdi_id || source.number !== row.number || source.date !== row.date ||
      source.original_sha256 !== value.original_sha256 || !sale.files.some(f => f.kind === 'notice' && f.sha256 === source.receipt_sha256) ||
      source.rows.reduce((n, item) => n + cents(item.total), 0n) !== cents(row.document_total)) throw changed();
  const rates = new Set(source.rows.map(row => row.rate));
  const sources = new Set([source.source, ...value.prior_credits.map(p => p.source)]);
  if (sources.size !== value.prior_credits.length + 1 || new Set(value.notes.map(n => n.id)).size !== value.notes.length) throw changed();
  for (const { rows } of [source, ...value.prior_credits, ...value.notes]) {
    if (!rows.length || new Set(rows.map(r => r.rate)).size !== rows.length || rows.some(r =>
      !rates.has(r.rate) || !['4.00', '5.00', '10.00', '22.00'].includes(r.rate) ||
      cents(r.taxable) <= 0n || cents(r.tax) < 0n || cents(r.taxable) + cents(r.tax) !== cents(r.total))) throw changed();
  }
  if (value.status !== 'approved' && value.available_for_new_notes.length) throw changed();
  const after = (rows: Band[], used: Band[]) => rows.map(item => {
    const left = { ...item };
    for (const key of ['taxable', 'tax', 'total'] as const) {
      const units = used.filter(u => u.rate === item.rate).reduce((n, r) => n - cents(r[key]), cents(item[key]));
      if (units < 0n) throw changed();
      left[key] = money(units);
    }
    return left;
  });
  const expected = after(source.rows, value.prior_credits.flatMap(p => p.rows));
  if (await checksum(expected) !== await checksum(value.available_after_imports)) throw changed();
  if (value.status === 'approved') {
    const r = value.latest;
    if (!r || r.action !== 'approve' || r.source !== sale.id || r.history_sha256 !== value.history_sha256 ||
        r.profile_version !== value.profile_version || r.history_entries !== value.history_entries ||
        await checksum(r.available_after_imports) !== await checksum(expected) || await checksum(r.original) !== await checksum(source) ||
        await checksum(r.prior_credits) !== await checksum(value.prior_credits)) throw changed();
    const available = after(expected, value.notes.filter(n => n.reserved).flatMap(n => n.rows));
    if (await checksum(available) !== await checksum(value.available_for_new_notes)) throw changed();
  }
}
