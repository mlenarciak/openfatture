import type { components } from '@/api/v1-schema';
import { isCivilDate, todayInRome, type CivilDate } from '@openfatture/domain/civil-date';
import { assessForeignPurchase, foreignPurchaseCases, integrationTypes, type ForeignRules } from '@openfatture/domain/foreign-purchase';
import { LocalizedError } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';

declare const __FOREIGN_RULES__: ForeignRules;
export const rates = [...new Set(__FOREIGN_RULES__.flatMap(rule => rule.rates))];
export const assessmentFor = (purchase: unknown, date: CivilDate) => assessForeignPurchase(purchase, date, __FOREIGN_RULES__);
export type Purchase = components['schemas']['ForeignPurchase'];
export type Preview = components['schemas']['ForeignPurchasePreview'];
export type Draft = components['schemas']['SelfInvoice'];
export type Register = components['schemas']['ForeignPurchaseList'];
export type Category = Purchase['purchase']['kind'];
export type Area = { company: string; live: boolean };
export type Terms = Omit<Preview, 'object'>;
export const validSource = (id: string) => /^fpu_[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
export const validDraft = (id: string) => /^sinv_[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
export const fingerprint = (value: string) => /^[0-9a-f]{64}$/.test(value);
export const invalid = () => new LocalizedError('foreign.invalid');
const amount = (value: string) => /^\d{1,12}\.\d{2}$/.test(value);
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

function basis(data: Pick<Terms, 'company' | 'livemode' | 'assessment' | 'review_sha256'>, ctx: Area) {
  const { assessment: a } = data;
  if (data.company !== ctx.company || data.livemode !== ctx.live || !fingerprint(data.review_sha256) ||
      !amount(a.supplier_amount) || !amount(a.tax) || a.revenue_effect !== '0.00') throw invalid();
  if (a.result === 'review_document') {
    if (!a.document_type || !integrationTypes.includes(a.document_type) || !a.document_date || !isCivilDate(a.document_date) ||
        !a.reporting_target || !isCivilDate(a.reporting_target) || !a.document_total || !amount(a.document_total) ||
        (a.date_basis !== 'operation_on' && a.date_basis !== 'received_on')) throw invalid();
  } else if (a.result !== 'outside_reporting' || a.document_date !== null || a.document_type !== null ||
      a.document_total !== null || a.reporting_target !== null || a.date_basis !== null || a.tax !== '0.00') throw invalid();
}

export function inspectRegister(data: Register, ctx: Area, filter: Category | '', cursor?: string) {
  if (data.object !== 'list' || new Set(data.data.map(row => row.id)).size !== data.data.length ||
      data.has_more !== !!data.next_cursor || (cursor && data.next_cursor === cursor)) throw invalid();
  for (const row of data.data) {
    basis(row, ctx);
    if (row.object !== 'foreign_purchase' || !validSource(row.id) || !foreignPurchaseCases.includes(row.kind) ||
        !row.supplier_name || !row.supplier_country || (filter && row.kind !== filter) ||
        !row.original.number || !fingerprint(row.original.sha256) || !isCivilDate(row.original.date) ||
        (row.assessment.document_type ? !row.self_invoice || !validDraft(row.self_invoice) : row.self_invoice !== null)) throw invalid();
  }
  return data;
}

export async function inspectTerms(data: Terms, ctx: Area) {
  basis(data, ctx);
  const { review_sha256, ...terms } = data;
  const { reviewed_on, buyer, example, purchase, assessment } = terms;
  const name = buyer.identity.name;
  if (!isCivilDate(reviewed_on) || !Number.isSafeInteger(data.profile_version) || data.profile_version < 1 ||
      buyer.identity.country !== 'IT' || !buyer.identity.vat_number || (!name.denomination && (!name.first_name || !name.last_name)) ||
      (assessment.document_type ? !example?.test_marker || example.number !== 'TEST-AF/0' || !fingerprint(example.sha256) ||
        !example.schemas.length || !Number.isSafeInteger(example.bytes) || example.bytes < 1 : example !== null) ||
      review_sha256 !== await checksum(terms)) throw invalid();
  try {
    const expected = assessmentFor(purchase, reviewed_on);
    if (!same(expected.purchase, purchase) || !same(expected.assessment, assessment)) throw invalid();
  } catch { throw invalid(); }
}

export async function inspectSource(row: Purchase, ctx: Area, id: string) {
  const { object, id: source, recorded, classification_checked, prior_filing_checked, self_invoice, ...terms } = row;
  if (!validSource(source) || source !== id || object !== 'foreign_purchase' || !classification_checked || !prior_filing_checked ||
      !recorded.actor.id || !Number.isFinite(Date.parse(recorded.at)) || todayInRome(new Date(recorded.at)) !== row.reviewed_on ||
      (terms.assessment.document_type ? !self_invoice || !validDraft(self_invoice) : self_invoice !== null)) throw invalid();
  await inspectTerms(terms, ctx);
  return row;
}

/** Never offer work on the strength of the register projection alone. Check the
 * independently retrieved draft against the full, dated purchase review. */
export function inspectPair(row: Purchase, draft: unknown): Draft {
  const { assessment: a, purchase: p, buyer, recorded, profile_version, review_sha256, company, livemode, example } = row;
  if (!row.self_invoice || !validDraft(row.self_invoice) || !same(draft, {
    object: 'self_invoice', id: row.self_invoice, version: 1, company, livemode, foreign_purchase: row.id,
    status: 'draft', number: null, document_type: a.document_type, date: a.document_date, currency: p.currency,
    supplier_name: p.supplier.name, supplier_country: p.supplier.address.country, supplier_number: p.original.number,
    date_basis: a.date_basis, supplier_amount: a.supplier_amount, tax: a.tax, document_total: a.document_total,
    revenue_effect: '0.00', reporting_target: a.reporting_target, review_sha256, created: recorded,
    supplier_details: p.supplier, original: p.original, buyer, profile_version, lines: p.lines, summaries: a.summaries,
    rules_version: a.rules_version, example,
  })) throw invalid();
  return draft as Draft;
}
