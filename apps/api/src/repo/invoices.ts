/**
 * Invoices (plan §3.3 `Invoice`, §3.8, §4.5 AP1–AP3, AP8; PR-31): the `INV#` item of the mode partition, its GSI1 list
 * by document date and number (AP2), the materialised `XCI#` index of a saved customer's invoices (AP3), the
 * `client_reference_id` guard (AP8), and the numbering items PR-25 seeds (`SER#`, `SERCTR#`) with the `NUM#` guard.
 *
 * The record keeps the derived invoice (`document`, as `derive()` returned it) beside the lifecycle fields; drafts are
 * derived again on every write and at finalize, finalized ones never. Handlers build every key here.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { civilDateSchema, type Invoice } from '@openfatture/domain';
import { when, type Item, type WriteOp } from '@openfatture/storage';
import { installationId } from './installations.js';
import type { ListRequest } from './cursor.js';
import { guards, moveCustomerInvoice, releaseGuard, type CustomerInvoiceEntry } from './guards.js';
import { gsi1, gsi2, InvalidKeyError, keys, listPartition, partition, shardOf } from './keys.js';
import { stampOf, type TenantScope } from './scope.js';

const timestamp = z.iso.datetime();
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
export const INVOICE_ID = new RegExp(`^inv_${ULID}$`);
export const SERIES_ID = new RegExp(`^ser_${ULID}$`);
/**
 * The fiscal status (§3.8). PR-31 issues drafts, finalizes, reopens and voids; from `send` on (PR-35) the status is
 * derived from the transmission attempts (`deriveTransmission`, packages/providers): `submitting` … `delivered`.
 */
export const TRANSMISSION_STATUSES = ['submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'] as const;
export const INVOICE_STATUSES = ['draft', 'finalized', 'voided', ...TRANSMISSION_STATUSES] as const;
export type InvoiceStatus = typeof INVOICE_STATUSES[number];
/** Statuses with an open transmission: the stuck sweep's `OPEN#` queue holds them (§4.4, AP18). */
export const OPEN_STATUSES: ReadonlySet<InvoiceStatus> = new Set(['submitting', 'submitted']);

const actorSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('user'), subject: z.string().min(1) }),
  z.strictObject({ type: z.literal('api_key'), key: z.string().min(1), agent: z.boolean(), installation: installationId.optional() }),
  z.strictObject({ type: z.literal('system'), name: z.string().min(1) }),
]);
/**
 * Where a stored default or advisory applies: its position in the derivation's list (`at`, so the representation
 * keeps the derivation's order) and its pointers. A rule or advisory that repeats on each of 500 lines is stored once,
 * with 500 occurrences, so the record stays within an item (§4.5).
 */
const occurrenceSchema = z.tuple([z.int().min(0), z.string()], z.string().nullable());
/** A place as the API reads it; stored as the tuple `[at, pointer, invoice_pointer?, fatturapa_path?]` (a 500-line invoice has thousands). */
export interface Occurrence { readonly at: number; readonly pointer: string; readonly invoice_pointer?: string; readonly fatturapa_path?: string }
const packOccurrence = ({ at, pointer, invoice_pointer, fatturapa_path }: Occurrence): z.output<typeof occurrenceSchema> =>
  fatturapa_path !== undefined ? [at, pointer, invoice_pointer ?? null, fatturapa_path] : invoice_pointer !== undefined ? [at, pointer, invoice_pointer] : [at, pointer];
const unpackOccurrence = ([at, pointer, invoice_pointer, fatturapa_path]: z.output<typeof occurrenceSchema>): Occurrence =>
  ({ at, pointer, ...(typeof invoice_pointer === 'string' ? { invoice_pointer } : {}), ...(typeof fatturapa_path === 'string' ? { fatturapa_path } : {}) });
/** The `defaults_applied` entries of one rule and value, without their texts, which `defaultApplied()` rebuilds from the rule ID (§3.4). */
export const storedDefaultSchema = z.strictObject({
  occurrences: z.array(occurrenceSchema).min(1), rule: z.string(), value: z.unknown().optional(), uncertainty: z.string().optional(), source_url: z.string().optional(),
  setting: z.strictObject({ value: z.unknown(), is_default: z.boolean(), verified_by_accountant: z.boolean() }).optional(),
});
/** The advisories of one code and message of the last derivation (or of finalize), with the IT/EN message. */
export const storedWarningSchema = z.strictObject({
  occurrences: z.array(occurrenceSchema).min(1), code: z.string(), message: z.strictObject({ en: z.string(), it: z.string() }),
  params: z.record(z.string(), z.unknown()).optional(), source_url: z.string().optional(), sdi_code: z.string().optional(), uncertainty: z.string().optional(),
});
/**
 * Groups entries that differ only in where they apply: `place` gives an entry's occurrence (without `at`), `rest` what
 * the group shares. Groups keep the order of their first entry; occurrences keep the derivation's index.
 */
export function groupOccurrences<T, G extends Record<string, unknown>>(entries: readonly T[], place: (entry: T) => Omit<Occurrence, 'at'>, rest: (entry: T) => G, key: (group: G) => string): Array<G & { occurrences: Array<z.output<typeof occurrenceSchema>> }> {
  const groups = new Map<string, G & { occurrences: Array<z.output<typeof occurrenceSchema>> }>();
  entries.forEach((entry, at) => {
    const shared = rest(entry);
    const id = key(shared);
    const group = groups.get(id) ?? groups.set(id, { ...shared, occurrences: [] }).get(id)!;
    group.occurrences.push(packOccurrence({ at, ...place(entry) }));
  });
  return [...groups.values()];
}
/** The entries of groups back in the derivation's order. */
export const ungroup = <G extends { occurrences: ReadonlyArray<z.output<typeof occurrenceSchema>> }>(groups: readonly G[]): Array<{ group: G; occurrence: Occurrence }> =>
  groups.flatMap(group => group.occurrences.map(packed => ({ group, occurrence: unpackOccurrence(packed) }))).sort((a, b) => a.occurrence.at - b.occurrence.at);

/**
 * The number an invoice holds (FISC-01, FISC-09): its series (`SER#` ID and code), the calendar year of the counter,
 * the sequence and the Numero printed from them. Kept when a finalized invoice is reopened; released by `void`, which
 * restores the counter's `last_date` to what it was before this finalize (`previous_last_date`).
 */
export const numberingSchema = z.strictObject({
  series: z.string().regex(SERIES_ID), series_code: z.string().min(1).max(10), year: z.int().min(2000).max(2999),
  sequence: z.int().min(1), number: z.string().min(1).max(20), previous_last_date: civilDateSchema.nullable(),
});
export type Numbering = z.output<typeof numberingSchema>;

/**
 * The transmission as the invoice keeps it (§3.8, PR-35): what `deriveTransmission` makes of its attempts, small
 * enough for the item (the attempts hold the rest: `GET …/transmissions`). SdI's errors are kept by code; their texts
 * come from the SdI code list when the invoice is shown.
 */
export const sdiSummarySchema = z.strictObject({
  phase: z.enum(['queued', 'in_flight', 'reconciling']).optional(), scheduled_for: timestamp.optional(),
  best_attempt: z.int().min(1), attempts: z.int().min(1), adapter: z.string().min(1).max(20),
  file_name: z.string().max(60).optional(), sdi_id: z.string().max(20).optional(), delivered_at: z.string().max(40).optional(), available_at: civilDateSchema.optional(),
  errors: z.array(z.strictObject({ code: z.string().max(10), fatturapa_path: z.string().max(300).optional(), origin: z.enum(['validator', 'registry', 'test_scenario', 'recipient_code']) })).max(20).optional(),
  errors_truncated: z.literal(true).optional(),
  issues: z.array(z.strictObject({ code: z.string().max(60), message: z.strictObject({ en: z.string().max(1000), it: z.string().max(1000) }) })).max(20).optional(),
  operator_alarm: z.boolean(),
  /** The best attempt failed after the provider took the file (it may have reached SdI): never reopened (PR-35). */
  uncertain: z.literal(true).optional(),
  /** When the invoice entered its status: the `OPEN#` sort key, so the stuck sweep finds the oldest first. */
  status_at: timestamp,
  sent_at: timestamp,
});
export type SdiSummary = z.output<typeof sdiSummarySchema>;

/** FISC-05: the canonical render in `Workspace` (content-addressed; its key never leaves the API). */
export const canonicalArtifactSchema = z.strictObject({
  key: z.string().min(1).max(512), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.int().min(1), created: timestamp,
  /** Live mode: when this file was first handed out (`GET …/xml`); a file rendered again after a reopen has none yet. */
  downloaded_at: timestamp.optional(),
});

export const invoiceRecordSchema = z.strictObject({
  object: z.literal('invoice'), id: z.string().regex(INVOICE_ID), livemode: z.boolean(), status: z.enum(INVOICE_STATUSES),
  /** The derived invoice: written only from `derive()`'s output, so it is not validated again here. */
  document: z.record(z.string(), z.unknown()),
  /** Internal issuance evidence and immutable source of a linked adjustment. */
  issuer_fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // A reviewed migration remains outside INV. Its exact bytes identify one credit balance across revisions.
  origin_import: z.strictObject({
    id: z.string().regex(/^imp_[0-9A-HJKMNP-TV-Z]{26}$/), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    review_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  origin_recurrence: z.strictObject({
    id: z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}$/), cycle: z.int().positive().max(120),
    occurrence_key: z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}\/\d{3}$/), source: z.string().regex(INVOICE_ID),
    review_sha256: z.string().regex(/^[a-f0-9]{64}$/), draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  origin_deliveries: z.strictObject({
    id: z.string().regex(/^dbi_[0-9A-HJKMNP-TV-Z]{26}$/), review_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  origin_quote: z.strictObject({
    id: z.string().regex(/^qte_[0-9A-HJKMNP-TV-Z]{26}$/), quote_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  origin_invoice: z.string().regex(INVOICE_ID).optional(),
  origin_lines: z.array(z.int().positive()).max(500).optional(),
  defaults: z.array(storedDefaultSchema), warnings: z.array(storedWarningSchema),
  numbering: numberingSchema.optional(),
  artifacts: z.strictObject({ canonical: canonicalArtifactSchema.optional() }).optional(),
  /** From the first `send` on (PR-35). */
  sdi: sdiSummarySchema.optional(),
  fiscal_issuance: z.enum(['not_issued', 'pending', 'issued', 'contested']).optional(),
  /** Increases with every write (`ETag`, `If-Match`). */
  version: z.int().min(1),
  /** Increases when a finalized invoice is reopened (FISC-09). */
  revision: z.int().min(1),
  created_by: actorSchema, created: timestamp, updated: timestamp, finalized_at: timestamp.optional(), voided_at: timestamp.optional(),
  /**
   * When a canonical XML of this live invoice was first handed out (`GET …/xml`); it stays through a reopen. Its holder
   * may have sent the file to SdI by hand, so from then on the number counts as issued: the invoice never voids, keeps
   * its date, and reopens only after SdI rejected that file (`reason: sdi_rejected`).
   */
  exported_at: timestamp.optional(),
});
export type InvoiceRecord = z.output<typeof invoiceRecordSchema>;
/** The derived invoice of a record. */
export const documentOf = (record: InvoiceRecord) => record.document as unknown as Invoice;

/**
 * The stored item. AP2's GSI1 sort key is `<date>#<sequence, 12 digits>#<id>` (a draft has sequence 0), so a list in
 * descending order is by date, then number (API-10). An invoice with an open transmission is in AP18's `OPEN#` queue,
 * by the time it entered its status (PR-35); a put without it takes it out.
 */
export function invoiceItem(scope: TenantScope, record: InvoiceRecord): Item {
  const parsed = invoiceRecordSchema.parse(record);
  const document = documentOf(parsed);
  const key = keys.entity(scope, 'INV', parsed.id);
  const open = OPEN_STATUSES.has(parsed.status) && parsed.sdi ? gsi2('OPEN', shardOf(key), parsed.sdi.status_at, key) : {};
  return { ...key, tenant: stampOf(scope), ...gsi1(scope, 'INV', [document.date, parsed.numbering?.sequence ?? 0], parsed.id), ...open, ...parsed } as Item;
}

/** AP3: the index entry of an invoice to a saved customer; none for an inline party. */
function customerEntry(record: InvoiceRecord | undefined): CustomerInvoiceEntry | undefined {
  if (!record) return undefined;
  const document = documentOf(record);
  return typeof document.customer === 'string' ? { customer: document.customer, date: document.date, invoice: record.id } : undefined;
}

/**
 * The guard and index operations that move an invoice from `before` to `after` (either absent on a create or a
 * delete): the `client_reference_id` guard (claimed with a label, so a held one is a 409, and released), and the
 * `XCI#` entry, moved when the customer or the date changes.
 */
export function invoiceIndexOps(scope: TenantScope, before: InvoiceRecord | undefined, after: InvoiceRecord | undefined): { claim?: WriteOp; others: WriteOp[] } {
  const id = (after ?? before)!.id;
  const others = moveCustomerInvoice(scope, customerEntry(before), customerEntry(after));
  const [oldRef, newRef] = [before && documentOf(before).client_reference_id, after && documentOf(after).client_reference_id];
  if (oldRef === newRef) return { others };
  if (oldRef !== undefined) others.push({ delete: keys.uniqueReference(scope, 'INV', oldRef), when: when.or(when.itemAbsent, when.eq('owner', id)) });
  return { ...(newRef !== undefined ? { claim: guards.uniqueReference(scope, 'INV', newRef, id) } : {}), others };
}

/** The guard of an invoice's `client_reference_id` (AP8), whose `owner` is the invoice. */
export const invoiceReferenceKey = (scope: TenantScope, reference: string) => keys.uniqueReference(scope, 'INV', reference);

/** AP2: the invoices of the scope by date and number, newest first; `from`/`to` bound the document date. */
export function receivedInvoiceListQuery(scope: TenantScope): ListRequest['query'] {
  return { index: 'gsi1', pk: listPartition(scope, 'RIN'), order: 'desc' };
}
export function selfInvoiceQuery(scope: TenantScope, range: { from?: string; to?: string } = {}): ListRequest['query'] {
  return { ...invoiceListQuery(scope, range), pk: listPartition(scope, 'SINV') };
}

export function invoiceListQuery(scope: TenantScope, range: { from?: string; to?: string } = {}): ListRequest['query'] {
  const sk = range.from !== undefined || range.to !== undefined ? { between: [range.from ?? '0000-00-00', `${range.to ?? '9999-99-99'}#~`] as const } : undefined;
  return { index: 'gsi1', pk: listPartition(scope, 'INV'), order: 'desc', ...(sk ? { sk } : {}) };
}
/** AP3: a saved customer's index entries, newest first (each names its invoice). */
export function customerInvoicesQuery(scope: TenantScope, customer: string): ListRequest['query'] {
  const { sk } = keys.customerInvoice(scope, customer, '2000-01-01', 'inv_00000000000000000000000000');
  return { pk: partition(scope), sk: { prefix: sk.slice(0, sk.indexOf('#', 4) + 1) }, order: 'desc' };
}

// Numbering (§4.5 `SER#`, `SERCTR#`, `NUM#`; FISC-01, FISC-09).
/** Keep the invoice-specific guards out of the key builders shared with sign-up.
 * A series code is unique across annual rolls. Credits share a cap across all series. */
export function seriesCodeKey(scope: TenantScope, code: string) {
  if (typeof code !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,9}$/.test(code)) throw new InvalidKeyError('Invalid series code');
  return { pk: partition(scope), sk: 'UNQ#SER#' + createHash('sha256').update(code, 'utf8').digest('hex') };
}
export function creditBalanceKey(scope: TenantScope, invoice: string) {
  if (typeof invoice !== 'string' || !INVOICE_ID.test(invoice)) throw new InvalidKeyError('Invalid credit source');
  return { pk: partition(scope), sk: 'CREDIT#' + invoice };
}

/** Legacy FV seeds have no format or opening date. Additional registers have immutable opening terms. */
export const seriesSchema = z.looseObject({
  object: z.literal('numbering_series'), id: z.string().regex(SERIES_ID), code: z.string().min(1).max(10), default: z.boolean().optional(),
  numbering_authority: z.enum(['openfatture', 'erp']).optional(),
  format: z.string().min(1).max(40).optional(), start: z.int().min(1).optional(), not_before: civilDateSchema.optional(),
});
export type Series = z.output<typeof seriesSchema>;
/** The series of the scope (a company has a handful): a query of `SER#` in the mode partition. */
export function seriesListQuery(scope: TenantScope): ListRequest['query'] {
  const { sk } = keys.entity(scope, 'SER', 'ser_00000000000000000000000000');
  return { pk: partition(scope), sk: { prefix: sk.slice(0, sk.indexOf('#') + 1) } };
}

/**
 * The Numero of `sequence` in `series` (FISC-01) uses its format (`{code}`, `{seq}`, `{seq:N}` padded
 * to N digits, `{year}`), else the plain sequence (`1`, `2`, …), which the default series uses.
 */
export function formatNumber(series: Pick<Series, 'format'> & Partial<Pick<Series, 'code'>>, sequence: number, year: number): string {
  const format = (series.format ?? '{seq}').replace('{code}', series.code ?? '');
  return format.replace(/\{seq(?::(\d{1,2}))?\}|\{year\}/g, (token, width?: string) => (token === '{year}' ? String(year) : String(sequence).padStart(Number(width ?? 0), '0')));
}
/**
 * The counter of a series and calendar year: `next` is the number the next finalize takes, `last_date` the latest date
 * finalized, `held_last_date` the latest date a reopened invoice was finalized again with (which `void` must not forget).
 */
export const counterSchema = z.looseObject({
  next: z.int().min(1), last_date: civilDateSchema.optional(), held_last_date: civilDateSchema.optional(),
  opening_pending: z.string().regex(/^nop_[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
  opening_id: z.string().regex(/^nop_[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
  opening_not_before: civilDateSchema.optional(), numbered: z.boolean().optional(),
});
type CounterRead = { next: number; last_date?: string; held_last_date?: string };
const dateAsRead = (name: 'last_date' | 'held_last_date', value: string | undefined) => (value === undefined ? when.notExists(name) : when.eq(name, value));
export const counterKey = (scope: TenantScope, series: string, year: number) => keys.seriesCounter(scope, series, year);

/** The counter as read: its `next` and its `last_date` (absent: still absent). */
const counterRead = (read: CounterRead) => when.and(when.eq('next', read.next), dateAsRead('last_date', read.last_date));
/**
 * The operations that take number `sequence` of `series`/`year` for invoice `id` (ARCH-05 step 4): the counter moves
 * on from exactly the value read (`next` and `last_date`, or a counter not yet created for the year), and the number
 * guard is claimed. Both are labelled `number`, so a concurrent finalize that took it first, or a reopened invoice
 * finalized again with a later date meanwhile, is a retryable conflict: `last_date` never goes back.
 */
export function takeNumberOps(scope: TenantScope, input: { series: string; year: number; sequence: number; id: string; read: { next: number; last_date?: string; opening_id?: string | undefined } | undefined; date: string }): WriteOp[] {
  const { series, year, sequence, id, read, date } = input;
  const key = counterKey(scope, series, year);
  const last_date = read?.last_date !== undefined && read.last_date > date ? read.last_date : date;
  const counter: WriteOp = read
    ? { update: key, changes: { set: { next: sequence + 1, last_date, numbered: true } },
        when: when.and(counterRead(read), when.notExists('opening_pending'),
          read.opening_id ? when.eq('opening_id', read.opening_id) : when.notExists('opening_id')) }
    : { put: { ...key, tenant: stampOf(scope), object: 'series_counter', series, year, next: sequence + 1, last_date, numbered: true }, when: when.itemAbsent };
  return [counter, guards.number(scope, series, year, sequence, id)];
}
/**
 * A reopened invoice finalized again keeps its number. A later date moves the counter's `last_date`; any date at all is
 * kept in `held_last_date` (its maximum), so a later `void` of a higher number never sets `last_date` below it.
 */
export function counterDateOps(scope: TenantScope, numbering: Numbering, read: Omit<CounterRead, 'next'> | undefined, date: string): WriteOp[] {
  if (!read) return [];
  const last = read.last_date === undefined || read.last_date < date;
  const held = read.held_last_date === undefined || read.held_last_date < date;
  if (!last && !held) return [];
  const key = counterKey(scope, numbering.series, numbering.year);
  return [{ update: key, changes: { set: { ...(last ? { last_date: date } : {}), ...(held ? { held_last_date: date } : {}) } }, when: when.and(dateAsRead('last_date', read.last_date), dateAsRead('held_last_date', read.held_last_date)) }];
}
/**
 * `void` (FISC-09): only while the invoice holds the highest number of its series and year, which the handler checks
 * on the counter it read (`next` is this sequence + 1). `counter` goes back by one on the condition that it is still
 * as read (the handler labels it `highest`); `guard` releases the number guard, so the next finalize takes the number
 * again. `last_date` goes back to what it was before this number (`previous_last_date`), but never below a date a
 * reopened invoice was finalized again with (`held_last_date`), and a `last_date` such an invoice moved past this
 * invoice's own `date` stays: the date-order warning keeps seeing every remaining invoice's date.
 */
export function releaseNumberOps(scope: TenantScope, numbering: Numbering, id: string, read: CounterRead, date: string): { counter: WriteOp; guard: WriteOp } {
  const key = counterKey(scope, numbering.series, numbering.year);
  const later = (a: string | null | undefined, b: string | null | undefined) => (a === null || a === undefined ? b ?? null : b === null || b === undefined || a >= b ? a : b);
  const own = later(numbering.previous_last_date, date)!;
  const last_date = read.last_date !== undefined && read.last_date > own ? read.last_date : later(numbering.previous_last_date, read.held_last_date);
  return {
    counter: { update: key, changes: { set: { next: numbering.sequence, ...(last_date !== null ? { last_date } : {}) }, ...(last_date === null ? { remove: ['last_date'] } : {}) }, when: when.and(counterRead(read), dateAsRead('held_last_date', read.held_last_date)) },
    guard: releaseGuard(keys.numberGuard(scope, numbering.series, numbering.year, numbering.sequence), id),
  };
}
