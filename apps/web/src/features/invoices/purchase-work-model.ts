import { isCivilDate } from '@openfatture/domain/civil-date';
import { isValidDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { checksum } from '@/lib/checksum';

export type Search = components['schemas']['SearchPurchaseInboxRequest'];
export type Result = components['schemas']['PurchaseInboxPage'];
export type File = Result['data'][number];
export type Category = NonNullable<Change['category']>;
export type Entry = components['schemas']['PurchaseClassification'];
export type Change = components['schemas']['PurchaseClassificationRequest'];
export type Origin = Pick<Entry, 'purchase' | 'company' | 'livemode' | 'received_invoice' | 'review' | 'source_sha256' | 'body_index'>;
export const categories: Category[] = ['goods', 'services', 'travel', 'accommodation', 'transport', 'commissions',
  'software', 'professional_services', 'equipment', 'rent', 'utilities', 'office', 'other'];
export const states = ['pending', 'held', 'approved', 'excluded'] as const;
export const changed = () => new LocalizedError('purchaseWork.stale');
const source = /^rin_[0-9A-HJKMNP-TV-Z]{26}$/;
const posted = /^pur_[0-9A-HJKMNP-TV-Z]{26}$/;
const digest = /^[a-f0-9]{64}$/;
export function categoryLabel(name?: Search['category']) {
  if (!name || name === 'unclassified') return 'purchaseWork.missingCategory';
  if (name === 'reopened') return 'purchaseWork.opened';
  return `purchaseWork.category.${name === 'other' ? 'cost_other' : name}` as const;
}
export function identify(value: string): Partial<Search> | undefined {
  const id = value.trim();
  if (!id) return {};
  if (/^[1-9]\d{0,11}$/.test(id)) return { sdi_id: id };
  if (source.test(id)) return { received_invoice: id };
  if (posted.test(id)) return { purchase: id };
  if (digest.test(id.toLowerCase())) return { sha256: id.toLowerCase() };
}

const fold = (value: string | null | undefined) => value?.trim().normalize('NFC').toLocaleUpperCase('it-IT') ?? '';
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function inspectCounts(page: Result['page']) {
  const { pending, held, approved, excluded, unclassified, reopened, missing_metadata, incomplete_files, files_examined } = page;
  if (![pending, held, approved, excluded, unclassified, reopened, missing_metadata, incomplete_files, files_examined].every(count) ||
      missing_metadata > files_examined || incomplete_files > files_examined || files_examined > 20 ||
      pending + held + approved + excluded > files_examined * 51 || pending + held + approved + excluded < files_examined ||
      unclassified + reopened > approved) throw changed();
  return page;
}

export function inspectResult(data: Result, company: string, live: boolean, query: Search, cursor?: string) {
  const seen = new Set<string>();
  if (data.object !== 'purchase_inbox' || data.company !== company || data.livemode !== live ||
    data.has_more !== !!data.next_cursor || (data.next_cursor && data.next_cursor === cursor) ||
    data.data.length > inspectCounts(data.page).files_examined) throw changed();
  const supplier = fold(query.supplier);
  for (const file of data.data) {
    if ((query.missing_metadata && file.metadata_present) || (supplier && !fold(file.supplier?.name).includes(supplier) &&
        supplier !== fold(file.supplier?.vat_number) && supplier !== fold(file.supplier?.vat_country) + fold(file.supplier?.vat_number))) throw changed();
    if (!source.test(file.received_invoice) || seen.has(file.received_invoice) || !digest.test(file.sha256) ||
      !/^[1-9]\d{0,11}$/.test(file.sdi_id) || !file.file_name || !file.documents.length || !Number.isFinite(Date.parse(file.received_at)) ||
      (query.received_invoice && query.received_invoice !== file.received_invoice) || (query.sha256 && query.sha256 !== file.sha256) ||
      (query.sdi_id && query.sdi_id !== file.sdi_id)) throw changed();
    seen.add(file.received_invoice);
    let last = -1;
    for (const doc of file.documents) {
      if (!Number.isSafeInteger(doc.body_index) || doc.body_index <= last || doc.body_index > 50 ||
        (doc.date !== null && !isCivilDate(doc.date)) || (doc.document_total !== null && !isValidDecimal(doc.document_total, 'amount')) ||
        (query.number && fold(query.number) !== fold(doc.number)) || (query.from && (!doc.date || doc.date < query.from)) ||
        (query.through && (!doc.date || doc.date > query.through)) || !count(doc.review_version) || !count(doc.classification_version) ||
        (!!doc.review !== !!doc.review_version) || (doc.state !== 'pending' && !doc.review) ||
        !states.includes(doc.state) || (doc.state === 'approved') !== !!doc.purchase ||
        (doc.purchase && (!posted.test(doc.purchase) || !doc.body_index || !doc.review)) ||
        (doc.category && (!categories.includes(doc.category) || !doc.purchase)) ||
        (!!doc.classification_version !== (!!doc.category || doc.classification_reopened)) ||
        (doc.classification_reopened && (!doc.purchase || doc.category)) ||
        (query.purchase && query.purchase !== doc.purchase) || (query.state && query.state !== doc.state) ||
        (query.category && (!doc.purchase || query.category !== (doc.classification_reopened ? 'reopened' : doc.category ?? 'unclassified')))) throw changed();
      last = doc.body_index;
    }
  }
  return data;
}

export async function inspectEntry(row: Entry, origin: Origin) {
  const { record_sha256, ...unsigned } = row;
  for (const name of Object.keys(origin) as (keyof Origin)[]) if (origin[name] !== row[name]) throw changed();
  if (row.object !== 'purchase_classification' || !Number.isSafeInteger(row.version) || row.version <= 0 ||
    !['user', 'api_key'].includes(row.actor.type) || !/^[0-9A-Za-z_-]{1,128}$/.test(row.actor.id) ||
    !Number.isFinite(Date.parse(row.created)) || (row.version === 1) !== (row.previous_sha256 === null) ||
    (row.version === 1) !== (row.reason === 'initial') || (row.previous_sha256 !== null && !digest.test(row.previous_sha256)) ||
    (row.action === 'assign' ? !['initial', 'reviewed', 'correction', 'reallocation'].includes(row.reason) ||
      !row.category || !categories.includes(row.category) :
      row.action !== 'reopen' || row.category !== null || !['needs_review', 'missing_evidence'].includes(row.reason)) ||
    await checksum(unsigned) !== record_sha256) throw changed();
  return row;
}

function follows(previous: Entry, next: Entry) {
  return previous.version + 1 === next.version && previous.record_sha256 === next.previous_sha256 &&
    (previous.action === 'reopen' ? next.reason === 'reviewed' : next.reason !== 'reviewed' && next.category !== previous.category);
}

export async function inspectHistory(data: components['schemas']['PurchaseClassificationList'], origin: Origin, after?: Entry) {
  if (data.object !== 'list' || data.has_more !== !!data.next_cursor || (!data.data.length && (after || data.has_more))) throw changed();
  let later = after;
  for (const row of data.data) {
    if (later && !follows(row, later)) throw changed();
    later = await inspectEntry(row, origin);
  }
  if (later && data.has_more !== (later.version > 1)) throw changed();
  return data;
}

export async function inspectReport(report: components['schemas']['PeriodExportFile']['report']) {
  const exceptions = report.exceptions.filter(item => item.code === 'supplier_classification');
  if (!report.classifications?.length && !exceptions.length) return;
  const docs = new Map(report.documents.map(doc => [doc.id, doc]));
  const last = new Map<string, Entry>();
  for (const row of report.classifications ?? []) {
    const doc = docs.get(row.purchase);
    const previous = last.get(row.purchase);
    if (!doc?.received_invoice || doc.kind !== 'purchase' || !doc.sha256 || !doc.review || !doc.body_index ||
        (previous ? !follows(previous, row) : row.version !== 1)) throw changed();
    await inspectEntry(row, { company: report.company, livemode: report.livemode, purchase: doc.id,
      received_invoice: doc.received_invoice, review: doc.review, body_index: doc.body_index, source_sha256: doc.sha256 });
    last.set(doc.id, row);
  }
  const reopened = new Map([...last].filter(([, row]) => row.action === 'reopen'));
  for (const item of exceptions) {
    const row = reopened.get(item.id);
    if (!row || item.version !== row.version || item.status !== row.reason) throw changed();
    reopened.delete(item.id);
  }
  if (reopened.size) throw changed();
}
