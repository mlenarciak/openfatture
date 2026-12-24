/**
 * Key builders for the single-table design (plan §4.5, ADR-0006). The only place, with `packages/storage`, where
 * key strings are written (an ESLint rule bans key literals elsewhere in the API). Every component is checked and
 * canonical: IDs are prefixed ULIDs, numbers are integers written one way, VAT numbers and dates have one form, and
 * free text has no `#` separator, control character or lone surrogate. So no input reaches another item's key, and a
 * guard that enforces uniqueness cannot be claimed twice under two spellings.
 */
import { createHash } from 'node:crypto';
import type { Key } from '@openfatture/storage';
import { ACCOUNT_ID, COMPANY_ID, OBJECT_ID } from './ids.js';
import type { AccountScope, TenantScope } from './scope.js';

export class InvalidKeyError extends Error { override name = 'InvalidKeyError'; }
const PART = /^[^#\p{Cc}\p{Cs}]{1,200}$/u;
const matching = (pattern: RegExp, what: string) => (value: string | number) => {
  const text = String(value);
  if (!pattern.test(text)) throw new InvalidKeyError(`Invalid ${what} ${JSON.stringify(text.slice(0, 40))}`);
  return text;
};
const part = matching(PART, 'key component');
const id = (value: string, pattern = OBJECT_ID) => { if (typeof value !== 'string' || !pattern.test(value)) throw new InvalidKeyError('Invalid object ID'); return value; };
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const hex = matching(/^[0-9a-f]{64}$/, 'sha256 hex digest');
/** A Cognito `sub` (UUID) or an operator-assigned subject. */
const subject = matching(/^[0-9A-Za-z_-]{1,128}$/, 'subject');
const year = (value: number) => { if (!Number.isInteger(value) || value < 2000 || value > 2999) throw new InvalidKeyError('Invalid year'); return String(value); };
/** A document number: a positive integer, written without leading zeros (one spelling per number). */
const documentNumber = (value: number) => { if (!Number.isSafeInteger(value) || value < 1) throw new InvalidKeyError('Invalid document number'); return String(value); };
const civilDate = matching(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'date');
const country = matching(/^[A-Z]{2}$/, 'country code');
/** A VAT number as FatturaPA's IdCodice: 1–28 upper-case letters or digits, without the country prefix. */
const vatCode = matching(/^[0-9A-Z]{1,28}$/, 'VAT number');
const partitaIva = matching(/^\d{11}$/, 'partita IVA');
const slug = matching(/^[a-z][a-z0-9_]{0,31}$/, 'name');
const fileNamePrefix = matching(/^[A-Z]{2}[0-9A-Z]{1,28}$/, 'file-name prefix');
const fileNameProgressive = matching(/^[0-9A-Za-z]{5}$/, 'file-name progressive');

/** Types of the mode partition `CMP#<cmp>#<mode>` addressed by one object ID (§4.5). */
export const PARTITION_TYPES = ['CUS', 'PRD', 'SER', 'INV', 'SINV', 'FPUR', 'REQ', 'ERP', 'RIN', 'COL', 'PAY', 'STM', 'RCR', 'QTE', 'DDT', 'DBI', 'NTF', 'WE', 'INS', 'PUR', 'IMP', 'EXP', 'EVT', 'AUD', 'MAIL'] as const;
export type PartitionType = typeof PARTITION_TYPES[number];
/** GSI1 lists (§4.5 AP2–AP7). */
export const LIST_TYPES = ['INV', 'SINV', 'RIN', 'COL', 'PAY', 'CUS'] as const;
export type ListType = typeof LIST_TYPES[number];
/** GSI2 queues (AP17–AP19), sharded 0–3; operator queues (AP20) are not sharded. */
export type WorkQueue = 'DUE' | 'OPEN' | 'UNDISP' | 'RECUR' | 'WHALERT';
export const WORK_SHARDS = 4;

const account = (scope: AccountScope | TenantScope) => `ACC#${id(scope.account, ACCOUNT_ID)}`;
const company = (scope: TenantScope) => `CMP#${id(scope.company, COMPANY_ID)}`;
/** The mode partition of a company: `CMP#<cmp>#<mode>`. */
export const partition = (scope: TenantScope) => `${company(scope)}#${scope.mode}`;
const idempotencyPartition = (scope: TenantScope) => `IDEMP#${id(scope.company, COMPANY_ID)}#${scope.mode}`;
/**
 * The legal-acceptance partition of a user (PR-24): `CONSENT#<sub>`, not `USER#<sub>`, so IAM can fence the pre-sign-up
 * trigger's writes to this prefix (`dynamodb:LeadingKeys`) away from the memberships.
 */
export const consentPartition = (sub: string) => `CONSENT#${subject(sub)}`;

/** A non-negative integer, zero-padded so that string order is numeric order. */
function padded(value: number, width: number) {
  if (!Number.isSafeInteger(value) || value < 0 || String(value).length > width) throw new InvalidKeyError('Invalid sortable number');
  return String(value).padStart(width, '0');
}

export const keys = Object.freeze({
  // Account partition
  account: (scope: AccountScope | TenantScope): Key => ({ pk: account(scope), sk: 'PROFILE' }),
  accountMember: (scope: AccountScope | TenantScope, sub: string): Key => ({ pk: account(scope), sk: `MEMBER#${subject(sub)}` }),
  accountCompany: (scope: AccountScope | TenantScope, companyId: string): Key => ({ pk: account(scope), sk: `CMP#${id(companyId, COMPANY_ID)}` }),
  accountKey: (scope: AccountScope | TenantScope, keyId: string): Key => ({ pk: account(scope), sk: `KEY#${id(keyId)}` }),
  // Company partition (mode-independent metadata, and the two fiscal profiles)
  company: (scope: TenantScope): Key => ({ pk: company(scope), sk: 'META' }),
  profile: (scope: TenantScope): Key => ({ pk: company(scope), sk: `PROFILE#${scope.mode}` }),
  companyMember: (scope: TenantScope, sub: string): Key => ({ pk: company(scope), sk: `MEMBER#${subject(sub)}` }),
  invitation: (scope: TenantScope, email: string): Key => ({ pk: company(scope), sk: `INVITE#${sha256(email.trim().toLowerCase())}` }),
  verification: (scope: TenantScope, requestId: string): Key => ({ pk: company(scope), sk: `VERIF#${id(requestId)}` }),
  binding: (scope: TenantScope, provider: string, env: string): Key => ({ pk: company(scope), sk: `BINDING#${slug(provider)}#${slug(env)}` }),
  companyKey: (scope: TenantScope, keyId: string): Key => ({ pk: company(scope), sk: `KEY#${id(keyId)}` }),
  // User partition: memberships in both directions are written in one transaction with MEMBER# (§4.5)
  membership: (sub: string, of: AccountScope | TenantScope): Key => ({ pk: `USER#${subject(sub)}`, sk: `MEMBERSHIP#${'company' in of ? company(of) : account(of)}` }),
  // Mode partition
  creditLink: (scope: TenantScope, source: string, note: string): Key => ({ pk: partition(scope), sk: ['CLINK', id(source), id(note)].join('#') }),
  communication: (scope: TenantScope, invoice: string, kind: string, message: string): Key =>
    ({ pk: partition(scope), sk: ['ICOM', id(invoice), slug(kind), id(message)].join('#') }),
  communicationDay: (scope: TenantScope, invoice: string, kind: string, day: string): Key =>
    ({ pk: partition(scope), sk: ['CDAY', id(invoice), slug(kind), civilDate(day)].join('#') }),
  communicationQuota: (scope: TenantScope, day: string): Key => ({ pk: partition(scope), sk: 'CQUOTA#' + civilDate(day) }),
  communicationBlock: (scope: TenantScope, recipient: string): Key => ({ pk: partition(scope), sk: 'CBLOCK#' + sha256(recipient.toLowerCase()) }),
  communicationRetry: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: 'CRETRY#' + hex(digest) }),
  testMail: (scope: TenantScope, kind: string, message: string): Key => ({ pk: partition(scope), sk: ['TM', slug(kind), id(message)].join('#') }),
  statementEntry: (scope: TenantScope, movement: string, version: number): Key =>
    ({ pk: partition(scope), sk: ['STENTRY', id(movement), padded(version, 12)].join('#') }),
  statementRelease: (scope: TenantScope, movement: string, version: number): Key =>
    ({ pk: partition(scope), sk: ['STREL', id(movement), padded(version, 12)].join('#') }),
  statementCash: (scope: TenantScope, payment: string): Key => ({ pk: partition(scope), sk: 'STCASH#' + id(payment) }),
  statementByPayment: (scope: TenantScope, payment: string, version: number): Key =>
    ({ pk: partition(scope), sk: ['STPAY', id(payment), padded(version, 12)].join('#') }),
  deliveryBillingReference: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'DBREF#' + hex(fingerprint) }),
  deliveryBillingLink: (scope: TenantScope, note: string, billing: string): Key =>
    ({ pk: partition(scope), sk: `DBLINK#${id(note)}#${id(billing)}` }),
  deliveryNoteReference: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'DREF#' + hex(fingerprint) }),
  deliveryNoteCounter: (scope: TenantScope, fiscalYear: number): Key => ({ pk: partition(scope), sk: 'DSEQ#' + year(fiscalYear) }),
  deliveryNoteNumber: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'DNUM#' + hex(fingerprint) }),
  deliveryNoteAction: (scope: TenantScope, note: string, version: number): Key =>
    ({ pk: partition(scope), sk: `DSTEP#${id(note)}#${padded(version, 9)}` }),
  submissionReference: (scope: TenantScope, reference: string): Key => ({ pk: partition(scope), sk: 'ERPREF#' + hex(reference) }),
  submissionSource: (scope: TenantScope, sha256: string): Key => ({ pk: partition(scope), sk: 'ERPFILE#' + hex(sha256) }),
  submissionCorrection: (scope: TenantScope, first: string): Key => ({ pk: partition(scope), sk: 'ERPNEXT#' + id(first) }),
  selfTrialCounter: (scope: TenantScope, period: number): Key => ({ pk: partition(scope), sk: 'AFTESTSEQ#' + year(period) }),
  selfTrialNumber: (scope: TenantScope, period: number, sequence: number): Key =>
    ({ pk: partition(scope), sk: ['AFTESTNUM', year(period), documentNumber(sequence)].join('#') }),
  selfTrialHistory: (scope: TenantScope, draft: string): Key => ({ pk: partition(scope), sk: 'AFTEST#' + id(draft) }),
  selfTrialFile: (scope: TenantScope, draft: string, attempt: number): Key =>
    ({ pk: partition(scope), sk: ['AFTESTXML', id(draft), documentNumber(attempt)].join('#') }),
  foreignPurchaseDocument: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'FPDOC#' + hex(fingerprint) }),
  foreignPurchaseFile: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: 'FPFILE#' + hex(digest) }),
  webhookAlerts: (scope: TenantScope, sub: string): Key => ({ pk: partition(scope), sk: 'WAS#' + sha256(subject(sub)) }),
  recurrenceReference: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'RCREF#' + hex(fingerprint) }),
  recurrenceSource: (scope: TenantScope, invoice: string): Key => ({ pk: partition(scope), sk: 'RCSRC#' + id(invoice) }),
  recurrenceDate: (scope: TenantScope, invoice: string, date: string): Key =>
    ({ pk: partition(scope), sk: 'RCDATE#' + id(invoice) + '#' + part(date) }),
  recurrenceStep: (scope: TenantScope, schedule: string, version: number): Key =>
    ({ pk: partition(scope), sk: 'RCSTEP#' + id(schedule) + '#' + String(version).padStart(10, '0') }),
  quoteReference: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'QREF#' + hex(fingerprint) }),
  statementReference: (scope: TenantScope, fingerprint: string): Key => ({ pk: partition(scope), sk: 'STMREF#' + hex(fingerprint) }),
  paymentByVersion: (scope: TenantScope, document: string, version: number): Key =>
    ({ pk: partition(scope), sk: ['CPAY', id(document), padded(version, 12)].join('#') }),
  paymentReference: (scope: TenantScope, reference: string): Key => ({ pk: partition(scope), sk: 'CREF#' + sha256(part(reference)) }),
  paymentReversal: (scope: TenantScope, payment: string): Key => ({ pk: partition(scope), sk: 'CREV#' + id(payment) }),
  collectionChange: (scope: TenantScope, document: string, version: number): Key =>
    ({ pk: partition(scope), sk: ['CHOLD', id(document), padded(version, 12)].join('#') }),
  installationReference: (scope: TenantScope, reference: string): Key => ({ pk: partition(scope), sk: 'INSREF#' + sha256(part(reference)) }),
  usage: (scope: TenantScope, period: string, created: string, resource: string): Key => ({
    pk: partition(scope), sk: ['USG', part(period), part(created), id(resource)].join('#'),
  }),
  entity: (scope: TenantScope, type: PartitionType, objectId: string): Key => ({ pk: partition(scope), sk: `${type}#${id(objectId)}` }),
  /** AP11: the attempts of one invoice, in order (the attempt number is zero-padded to sort). */
  transmission: (scope: TenantScope, invoice: string, attempt: number): Key => ({ pk: partition(scope), sk: `TX#${id(invoice)}#${padded(attempt, 4)}` }),
  /** AP12: one delivery per (endpoint, event). */
  delivery: (scope: TenantScope, endpoint: string, event: string): Key => ({ pk: partition(scope), sk: `DLV#${id(endpoint)}#${id(event)}` }),
  job: (scope: TenantScope, kind: string, jobId: string): Key => ({ pk: partition(scope), sk: `JOB#${slug(kind)}#${id(jobId)}` }),
  /** `series` is the numbering series' ID (`ser_…`). */
  seriesCounter: (scope: TenantScope, series: string, fiscalYear: number): Key => ({ pk: partition(scope), sk: `SERCTR#${id(series)}#${year(fiscalYear)}` }),
  routeHead: (scope: TenantScope): Key => ({ pk: partition(scope), sk: 'ROUTE' }),
  routeObservation: (scope: TenantScope, version: number): Key => ({ pk: partition(scope), sk: 'ROBS#' + padded(version, 10) }),
  numberingOpening: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'NOP#' + id(value) }),
  numberingRequest: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: 'NREQ#' + hex(digest) }),
  // An import belongs to an immutable historical journal. It cannot appear in INV, RIN, TX or JOB.
  statementExport: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'STEXP#' + id(value) }),
  statementExportClaim: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: 'STXCLAIM#' + hex(digest) }),
  periodExport: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'PEX#' + id(value) }),
  preservationHead: (scope: TenantScope): Key => ({ pk: partition(scope), sk: 'PVHEAD' }),
  preservationAt: (scope: TenantScope, sequence: number): Key => ({ pk: partition(scope), sk: 'PVREC#' + padded(sequence, 12) }),
  preservationItem: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'PVDOC#' + id(value) }),
  preservationCommand: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'PVREQ#' + hex(value) }),
  periodClaim: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: 'PCLAIM#' + hex(digest) }),
  historicalCreditPool: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'HCPOOL#' + hex(value) }),
  historicalCreditHead: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'HCHEAD#' + hex(value) }),
  historicalCreditAt: (scope: TenantScope, value: string, version: number): Key =>
    ({ pk: partition(scope), sk: 'HCREVIEW#' + hex(value) + '#' + padded(version, 12) }),
  historicalCreditCommand: (scope: TenantScope, value: string): Key => ({ pk: partition(scope), sk: 'HCCMD#' + hex(value) }),
  historyHead: (scope: TenantScope): Key => ({ pk: partition(scope), sk: 'HHEAD' }),
  historyAt: (scope: TenantScope, sequence: number): Key => ({ pk: partition(scope), sk: `HSEQ#${padded(sequence, 12)}` }),
  historyClaim: (scope: TenantScope, kind: 'source' | 'reference' | 'sdi' | 'document' | 'request', digest: string): Key =>
    ({ pk: partition(scope), sk: `HCLAIM#${slug(kind)}#${hex(digest)}` }),
  purchaseReview: (scope: TenantScope, delivery: string, index: number): Key =>
    ({ pk: partition(scope), sk: `PREV#${id(delivery)}#${padded(index, 3)}` }),
  purchaseDecision: (scope: TenantScope, delivery: string, review: string): Key =>
    ({ pk: partition(scope), sk: `PDEC#${id(delivery)}#${id(review)}` }),
  customerNotice: (scope: TenantScope, invoice: string, attempt: number, version: number): Key =>
    ({ pk: partition(scope), sk: `MCNOTE#${id(invoice)}#${padded(attempt, 4)}#${padded(version, 12)}` }),
  customerNoticeHead: (scope: TenantScope, invoice: string, attempt: number): Key =>
    ({ pk: partition(scope), sk: `MCHEAD#${id(invoice)}#${padded(attempt, 4)}` }),
  purchaseClassification: (scope: TenantScope, purchase: string, version: number): Key =>
    ({ pk: partition(scope), sk: `PCAT#${id(purchase)}#${padded(version, 12)}` }),
  purchaseClaim: (scope: TenantScope, digest: string): Key => ({ pk: partition(scope), sk: `PUNQ#${hex(digest)}` }),
  purchaseCounter: (scope: TenantScope, fiscalYear: number): Key => ({ pk: partition(scope), sk: `RINCTR#${year(fiscalYear)}` }),
  sandboxClock: (scope: TenantScope): Key => {
    if (scope.mode !== 'test') throw new InvalidKeyError('The sandbox clock exists in test mode only');
    return { pk: partition(scope), sk: 'CLOCK' };
  },
  /** Guard items (§4.5, ADR-0006 point 6): uniqueness is a conditional put in the same transaction, never an index. */
  uniqueReference: (scope: TenantScope, type: 'CUS' | 'INV' | 'SINV', reference: string): Key => ({ pk: partition(scope), sk: `UNQ#${type}REF#${sha256(reference)}` }),
  numberGuard: (scope: TenantScope, series: string, fiscalYear: number, number: number): Key => ({ pk: partition(scope), sk: `NUM#${id(series)}#${year(fiscalYear)}#${documentNumber(number)}` }),
  /** Materialised indexes: invoices of a customer (AP3) and customers by VAT number, non-unique (AP9). */
  customerInvoice: (scope: TenantScope, customer: string, date: string, invoice: string): Key => ({ pk: partition(scope), sk: `XCI#${id(customer)}#${civilDate(date)}#${id(invoice)}` }),
  customerVat: (scope: TenantScope, countryCode: string, vat: string, customer: string): Key => ({ pk: partition(scope), sk: `XCV#${country(countryCode)}${vatCode(vat)}#${id(customer)}` }),
  idempotency: (scope: TenantScope, method: string, path: string, idempotencyKey: string): Key => ({ pk: `${idempotencyPartition(scope)}#${sha256(`${method} ${path} ${idempotencyKey}`)}`, sk: 'IDEMP' }),
  // Global items: read and written by workers and the auth layer only (§5.1)
  // Channel operators only. No account, tenant, file name, VAT number or API route can select a case.
  incomingCases: (channel: string) => `SDICASE#${hex(channel)}`,
  incomingCaseFilter: (day: string) => `CASE#${civilDate(day)}#`,
  incomingCaseBacklog: 'OPEN#',
  incomingCaseHistory: (day: string, arrival: string) => `LOG#${civilDate(day)}#${hex(arrival)}#`,
  incomingCase: (channel: string, day: string, arrival: string): Key =>
    ({ pk: `SDICASE#${hex(channel)}`, sk: `CASE#${civilDate(day)}#${hex(arrival)}` }),
  incomingCaseOpen: (channel: string, day: string, arrival: string): Key =>
    ({ pk: `SDICASE#${hex(channel)}`, sk: `OPEN#${civilDate(day)}#${hex(arrival)}` }),
  incomingCaseEntry: (channel: string, day: string, arrival: string, version: number): Key =>
    ({ pk: `SDICASE#${hex(channel)}`, sk: `LOG#${civilDate(day)}#${hex(arrival)}#${padded(version, 12)}` }),
  apiKeyLookup: (secretSha256: string): Key => ({ pk: `APIKEY#${hex(secretSha256)}`, sk: 'KEY' }),
  /** One verified company per partita IVA (SEC-01): eleven digits, without the `IT` prefix. */
  vatClaim: (vatNumber: string): Key => ({ pk: `VATCLAIM#IT${partitaIva(vatNumber)}`, sk: 'CLAIM' }),
  /** FISC-11: the transmitter's `<country><id>`, then the 5-character progressive. */
  fileName: (prefix: string, chars: string): Key => ({ pk: `FNAME#${fileNamePrefix(prefix)}#${fileNameProgressive(chars)}`, sk: 'USED' }),
  inviteCode: (codeSha256: string): Key => ({ pk: `INVCODE#${hex(codeSha256)}`, sk: 'CODE' }),
  /** One acceptance of a legal text (PR-24): `<document>#<version>`, the version being the text's publication date. */
  consent: (sub: string, document: string, version: string): Key => ({ pk: consentPartition(sub), sk: `${slug(document)}#${civilDate(version)}` }),
  pointer: (kind: 'PREF' | 'SDIID' | 'ROUTE', provider: string, env: string, value: string): Key => ({ pk: `${kind}#${slug(provider)}#${slug(env)}#${part(value)}`, sk: 'PTR' }),
  providerEvent: (provider: string, env: string, dedupeKey: string): Key => ({ pk: `PEVT#${slug(provider)}#${slug(env)}#${part(dedupeKey)}`, sk: 'PEVT' }),
  rateBucket: (bucket: string): Key => ({ pk: `RATE#${part(bucket)}`, sk: 'STATE' }),
  providerToken: (provider: string, env: string, user: string): Key => ({ pk: `PTOK#${slug(provider)}#${slug(env)}#${part(user)}`, sk: 'TOKEN' }),
  // System items of the events core (§4.4, §4.9, ADR-0028): written only by the stream router and the scheduler
  /** The daily audit buffer: one partition per UTC day of mirroring, ordered by the record's time. */
  auditBuffer: (day: string, at: string, audit: Key): Key => ({ pk: auditBufferPartition(day), sk: `${part(at)}#${audit.pk}#${audit.sk}` }),
  /** The last UTC day whose buffer the scheduler has written to `FiscalArchive/audit/`. */
  auditArchiveCursor: (): Key => ({ pk: 'AUDARCH', sk: 'CURSOR' }),
  /** Where the scan sweep resumes (until PR-35 moves the sweep to GSI2): the page a sweep stopped at before its Lambda timeout. */
  sweepCursor: (): Key => ({ pk: 'SWEEP', sk: 'CURSOR' }),
});
/** The partition of one day's audit buffer, for the scheduler's query. */
export const auditBufferPartition = (day: string) => `AUDBUF#${civilDate(day)}`;

/**
 * The reserved GSI1 attributes of a listed item: `CMP#<cmp>#<mode>#<TYPE>` → `<sort parts>#<object ID>`. Numbers are
 * zero-padded to 12 digits (AP2 sorts by `<date>#<number padded>`), and the object ID ends every sort key so that it
 * is unique: DynamoDB returns index items with equal sort keys in no particular order.
 */
export const gsi1 = (scope: TenantScope, type: ListType, sort: ReadonlyArray<string | number>, objectId: string) =>
  ({ gsi1pk: `${partition(scope)}#${type}`, gsi1sk: [...sort.map(value => typeof value === 'number' ? padded(value, 12) : part(value)), id(objectId)].join('#') });
/**
 * The reserved GSI2 attributes of an item in a global work queue: `<sort>#<pk>#<sk>`. The item's own key ends the
 * sort key (§4.5 writes it so for every GSI2 queue, `DUE#`, `OPEN#`, `UNDISP#` and `OPSQ#`, for uniqueness), and the
 * shard spreads a queue over four partitions.
 */
export const gsi2 = (queue: WorkQueue, shard: number, sort: string, itemKey: Key) => {
  if (!Number.isInteger(shard) || shard < 0 || shard >= WORK_SHARDS) throw new InvalidKeyError('Invalid shard');
  return { gsi2pk: `${queue}#${shard}`, gsi2sk: `${part(sort)}#${itemKey.pk}#${itemKey.sk}` };
};
export const operatorQueue = (kind: string, created: string, itemKey: Key) => ({ gsi2pk: `OPSQ#${slug(kind)}`, gsi2sk: `${part(created)}#${itemKey.pk}#${itemKey.sk}` });
/** A stable shard for an item, so retries land in the same queue partition. */
export const shardOf = (itemKey: Key) => createHash('sha256').update(`${itemKey.pk}\u0000${itemKey.sk}`).digest()[0]! % WORK_SHARDS;
/**
 * AP19: the `UNDISP#` queue an outbox item (an `EVT#` event or an `AUD#` audit record) stays in until the router or
 * the sweep has dispatched it (§4.4, ADR-0028). Only the unit of work writes it; the dispatch removes it.
 */
export const undispatched = (itemKey: Key, created: string) => gsi2('UNDISP', shardOf(itemKey), created, itemKey);
/** The list's GSI1 partition value, for queries. */
export const listPartition = (scope: TenantScope, type: ListType) => `${partition(scope)}#${type}`;

/**
 * True when a scope may read the item at `key`: an account scope its account partition; a tenant scope its mode and
 * company partitions, and of the account partition only the account itself (its companies, members and keys are the
 * account roles', §5.2).
 */
export function readable(scope: AccountScope | TenantScope, key: { pk: string; sk?: string }): boolean {
  if (!('company' in scope)) return key.pk === account(scope);
  return key.pk === partition(scope) || key.pk === company(scope) || (key.pk === account(scope) && key.sk === 'PROFILE');
}

/**
 * Where a tenant's unit of work may write (§5.1, §5.2), by zone: `mode`, its mode partition; `other_mode`, the
 * company's other mode partition (company creation seeds both, §4.7); `profile`, a fiscal
 * profile of its company; `company`, the rest of its company partition (metadata, members, keys, bindings); `account`,
 * its account partition; `company_membership` and `account_membership`, the `USER#` side of its memberships;
 * `idempotency`, its idempotency records; `guard`, the global `FNAME#` and `VATCLAIM#` guards. Anything else (another
 * tenant, key lookups, pointers, invite codes) is refused here; the unit of work decides what each zone needs.
 */
export type WriteZone = 'mode' | 'other_mode' | 'profile' | 'company' | 'account' | 'company_membership' | 'account_membership' | 'idempotency' | 'guard';
export function writeZone(scope: TenantScope, key: Key): WriteZone {
  if (key.pk === partition(scope)) return 'mode';
  if (key.pk === partition({ ...scope, mode: scope.mode === 'test' ? 'live' : 'test' })) return 'other_mode';
  if (key.pk === company(scope)) return /^PROFILE#(test|live)$/.test(key.sk) ? 'profile' : 'company';
  if (key.pk === account(scope)) return 'account';
  if (key.sk === 'IDEMP' && key.pk.startsWith(`${idempotencyPartition(scope)}#`)) return 'idempotency';
  if (key.pk.startsWith('USER#') && key.sk === `MEMBERSHIP#${company(scope)}`) return 'company_membership';
  if (key.pk.startsWith('USER#') && key.sk === `MEMBERSHIP#${account(scope)}`) return 'account_membership';
  if ((key.pk.startsWith('FNAME#') && key.sk === 'USED') || (key.pk.startsWith('VATCLAIM#') && key.sk === 'CLAIM')) return 'guard';
  throw new InvalidKeyError('This item is outside the scope of the unit of work');
}

/** Stable table queries also work immediately after a review, without waiting for an index refresh. */
/** Access reports read the same primary rows as runtime authorization. */
const accessPrefixes = { members: 'MEMBER#', invitations: 'INVITE#', keys: 'KEY#', installations: 'INS#', webhooks: 'WE#' };
export type AccessSource = keyof typeof accessPrefixes;
export function accessQuery(scope: AccountScope | TenantScope, source: AccessSource) {
  if (!Object.hasOwn(accessPrefixes, source) || (!('company' in scope) && source !== 'members' && source !== 'keys')) {
    throw new InvalidKeyError('Invalid access list');
  }
  const pk = !('company' in scope) ? account(scope)
    : source === 'installations' || source === 'webhooks' ? partition(scope) : company(scope);
  return { pk, sk: { prefix: accessPrefixes[source] }, order: 'asc' as const };
}

/** Only primary, scoped rows can contribute to a period. No global, GSI or outbox scans. */
export const BOOK_PREFIXES = ['INV', 'TX', 'CREDIT', 'CLINK', 'RIN', 'PREV', 'PUR', 'PCAT', 'COL', 'PAY', 'CHOLD'] as const;
export type BookPrefix = typeof BOOK_PREFIXES[number];
export const booksQuery = (scope: TenantScope, prefix: BookPrefix) => {
  if (!BOOK_PREFIXES.includes(prefix)) throw new InvalidKeyError('Invalid journal');
  return { pk: partition(scope), sk: { prefix: prefix + '#' }, order: 'asc' as const };
};
export const routeObservations = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'ROBS#' }, order: 'desc' as const });
export const openingQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'NOP#' }, order: 'desc' as const });
export const importedRecordsQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'IMP#' }, order: 'asc' as const });
export const historicalCreditQuery = (scope: TenantScope, value: string) =>
  ({ pk: partition(scope), sk: { prefix: 'HCREVIEW#' + hex(value) + '#' }, order: 'desc' as const });
export const preservationQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'PVREC#' }, order: 'desc' as const });
export const STATEMENT_PREFIXES = ['STM', 'STMREF', 'STENTRY', 'STREL', 'STPAY', 'STCASH', 'PAY', 'CREV'] as const;
export type StatementPrefix = typeof STATEMENT_PREFIXES[number];
export const statementBooksQuery = (scope: TenantScope, prefix: StatementPrefix) => {
  if (!STATEMENT_PREFIXES.includes(prefix)) throw new InvalidKeyError('Invalid statement journal');
  return { pk: partition(scope), sk: { prefix: prefix + '#' }, order: 'asc' as const };
};
export const statementExportQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'STEXP#' }, order: 'desc' as const });
export const periodQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'PEX#' }, order: 'desc' as const });
export const creditLinksQuery = (scope: TenantScope, document: string) =>
  ({ pk: partition(scope), sk: { prefix: 'CLINK#' + id(document) + '#' }, order: 'asc' as const });
export const communicationQuery = (scope: TenantScope, kind: string, invoice?: string) =>
  ({ pk: partition(scope), sk: { prefix: (invoice ? 'ICOM#' + id(invoice) : 'TM') + '#' + slug(kind) + '#' }, order: 'desc' as const });
export const statementActivityQuery = (scope: TenantScope, source: 'movement' | 'payment', object: string) =>
  ({ pk: partition(scope), sk: { prefix: (source === 'movement' ? 'STENTRY#' : 'STPAY#') + id(object) + '#' }, order: 'desc' as const });
export const deliveryBillingsFor = (scope: TenantScope, note: string) =>
  ({ pk: partition(scope), sk: { prefix: `DBLINK#${id(note)}#` }, order: 'desc' as const });
export const deliveryNoteQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'DDT#' }, order: 'desc' as const });
export const requestLogQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'REQ#' }, order: 'desc' as const });
export const submissionQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'ERP#' }, order: 'desc' as const });
export const foreignPurchaseQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'FPUR#' }, order: 'desc' as const });
export const recurringQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'RCR#' }, order: 'desc' as const });
export const quoteQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'QTE#' }, order: 'desc' as const });
export const statementQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'STM#' }, order: 'desc' as const });
export const paymentQuery = (scope: TenantScope, document: string) =>
  ({ pk: partition(scope), sk: { prefix: 'CPAY#' + id(document) + '#' }, order: 'desc' as const });
export const installationQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'INS#' }, order: 'desc' as const });
export const usageQuery = (scope: TenantScope, period: string) => ({
  pk: partition(scope), sk: { prefix: 'USG#' + part(period) + '#' }, order: 'asc' as const,
});
export const purchaseQuery = (scope: TenantScope) => ({ pk: partition(scope), sk: { prefix: 'PUR#' }, order: 'desc' as const });
export const currentPurchaseReviews = (scope: TenantScope, delivery: string) =>
  ({ pk: partition(scope), sk: { prefix: `PREV#${id(delivery)}#` }, order: 'asc' as const });
export const customerNoticeQuery = (scope: TenantScope, invoice: string, attempt: number) =>
  ({ pk: partition(scope), sk: { prefix: `MCNOTE#${id(invoice)}#${padded(attempt, 4)}#` }, order: 'desc' as const });
export const classificationQuery = (scope: TenantScope, purchase: string) =>
  ({ pk: partition(scope), sk: { prefix: `PCAT#${id(purchase)}#` }, order: 'desc' as const });
export const decisionQuery = (scope: TenantScope, delivery: string) =>
  ({ pk: partition(scope), sk: { prefix: `PDEC#${id(delivery)}#` }, order: 'desc' as const });
