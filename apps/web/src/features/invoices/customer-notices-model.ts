import { isCivilDate, todayInRome } from '@openfatture/domain/civil-date';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';
import type { Invoice } from './model';

export type RecordEntry = components['schemas']['CustomerNotice'];
export type History = components['schemas']['CustomerNoticeList'];
export type Input = components['schemas']['CustomerNoticeRequest'];
export type Source = Pick<Invoice, 'id' | 'version' | 'livemode'> & { sdi: Pick<NonNullable<Invoice['sdi']>, 'sdi_id' | 'best_attempt' | 'available_at'> };
export type Next = { head: string; version: number; digest: string; cursor: string };

export const changed = () => new LocalizedError('mcContact.failure');
const digest = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function matches(row: RecordEntry | History, company: string, invoice: Source) {
  return row.company === company && row.invoice === invoice.id && row.livemode === invoice.livemode &&
    row.attempt === invoice.sdi.best_attempt;
}
function current(row: RecordEntry | History, invoice: Source) {
  return row.invoice_version === invoice.version && row.available_at === invoice.sdi.available_at && row.sdi_id === invoice.sdi.sdi_id;
}
async function inspect(row: RecordEntry, company: string, invoice: Source, version: number, expected: string | null) {
  const { record_sha256, ...entry } = row;
  if (row.object !== 'customer_notice' || !matches(row, company, invoice) || version < 1 || row.version !== version ||
      !digest(record_sha256) || record_sha256 !== expected || await checksum(entry) !== expected ||
      !(version === 1 ? row.previous_sha256 === null : digest(row.previous_sha256)) || !isCivilDate(row.available_at) ||
      !digest(row.review_sha256) || !row.actor?.id || !Number.isFinite(Date.parse(row.created))) throw changed();
  if (row.action === 'record') {
    if (!row.availability_explained || row.reason !== null || !row.method || !digest(row.evidence_sha256) ||
        !isCivilDate(row.notified_on) || row.notified_on < row.available_at || row.notified_on > todayInRome(new Date(row.created))) throw changed();
  } else if (row.action !== 'withdraw' || row.availability_explained || !row.reason || row.method !== null ||
      row.notified_on !== null || row.evidence_sha256 !== null || version === 1) throw changed();
}

export async function inspectPage(page: History, company: string, invoice: Source, next?: Next) {
  const { object, data, has_more, next_cursor, review_sha256, ...header } = page;
  const head = canonical({ ...header, review_sha256 });
  if (object !== 'customer_notice_list' || !matches(page, company, invoice) || !current(page, invoice) ||
      !Number.isSafeInteger(header.version) || header.version < 0 || (next && head !== next.head) ||
      has_more !== !!next_cursor || (next_cursor && next_cursor === next?.cursor)) throw changed();
  if (header.status === 'unavailable') {
    if (review_sha256 !== null) throw changed();
  } else if (!isCivilDate(header.available_at) || !header.sdi_id || await checksum(header) !== review_sha256) throw changed();
  let version = next?.version ?? header.version;
  let previous = next?.digest ?? header.previous_sha256;
  if (version && !data.length) throw changed();
  for (const row of data) {
    await inspect(row, company, invoice, version, previous);
    previous = row.previous_sha256;
    version--;
  }
  if (!next && header.status !== 'unavailable') {
    const latest = data[0];
    const reported = latest?.action === 'record' && latest.attempt_version === page.attempt_version && current(latest, invoice);
    if (header.status !== (reported ? 'reported' : 'needed')) throw changed();
  }
  if (next_cursor && previous && version > 0) return { head, version, digest: previous, cursor: next_cursor };
  if (has_more || version !== 0 || previous !== null) throw changed();
  return undefined;
}

export async function inspectResult(row: RecordEntry, invoice: Source, who: string, page: History, body: Input) {
  await inspect(row, page.company, invoice, page.version + 1, row.record_sha256);
  if (!current(row, invoice) || row.attempt_version !== page.attempt_version || row.actor.type !== 'user' ||
      row.actor.id !== who || body.review_sha256 !== page.review_sha256 || body.previous_sha256 !== page.previous_sha256 ||
      body.version !== page.version || Object.entries(body).some(([field, value]) => field !== 'version' && row[field as keyof RecordEntry] !== value)) throw changed();
}
