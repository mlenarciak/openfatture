// Standalone verifier shared by the browser and the downloadable Node 22 example.
// It operates on two local snapshots. It never requests an account, access token or network connection.
type Direction = 'credit' | 'debit';
type Scope = { company: string; livemode: boolean };
type Period = Scope & { period: string; through: string; currency: 'EUR'; totals: unknown };
type Actor = { actor: { type: 'user' | 'api_key'; id: string }; created: string };
type Booking = Scope & Actor & { id: string; amount: string; date: string; version: number };
type Posting = Booking & {
  object: 'payment'; document: string; side: 'receivable' | 'payable'; action: 'record' | 'reverse';
  reversed_by?: string; reverses: string | null; reason: string | null; method: string; reference: string;
};
type Facts = {
  direction: Direction; version: number; previous_sha256: string | null; review_sha256: string; matched: string; remaining: string;
};
type Movement = Booking & Facts & {
  object: 'statement_movement'; account: string; currency: 'EUR'; reference_sha256: string; evidence_sha256: string; state: string;
};
type Header = Facts & { payment: Posting; eligible: boolean };
type Entry = Scope & Actor & {
  object: 'statement_adjustment'; movement: string; version: number; previous_sha256: string | null; record_sha256: string;
  amount: string | null; document: string | null; matched_after: string; payment_matched_after: string | null;
  payment_previous_sha256: string | null; payment_version: number | null;
  request: {
    action: 'allocate' | 'release' | 'exclude' | 'reopen'; version: number; review_sha256: string;
    payment?: string; payment_review_sha256?: string; releases?: number; reason?: string; amount?: string;
  };
};
type FileHeader = Period & { id: string; sha256: string; bytes: number };
type Pair = Period & { period_export: string; period_sha256: string; bank_coverage_verified: false };
export type MonthlyFile = FileHeader & {
  object: 'period_export'; report: Period & { object: 'period_report.v1'; payments: Posting[] };
};
export type MatchingFile = FileHeader & Pair & {
  object: 'statement_export'; report: Pair & {
    object: 'statement_report.v1'; basis: 'cash_at_close_latest_matching'; movements: Movement[]; payments: Header[]; adjustments: Entry[];
  };
};
type Counts = { count: number; amount: bigint; matched: bigint; remaining: bigint; set_aside: bigint;
  partial_count: number; unmatched_count: number; set_aside_count: number };

export class InvalidStatementReport extends Error {
  constructor() { super('statement_report_invalid'); }
}
function check(value: unknown): asserts value { if (!value) throw new InvalidStatementReport(); }
function canonical(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (!x || typeof x !== 'object') return JSON.stringify(x);
  return '{' + Object.keys(x).sort().map(key => JSON.stringify(key) + ':' +
    canonical((x as Record<string, unknown>)[key])).join(',') + '}';
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const bytes = (x: unknown) => new TextEncoder().encode(canonical(x));
const digest = async (x: unknown) => Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes(x))),
  n => n.toString(16).padStart(2, '0')).join('');
const hash = (x: string) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const key = (x: string, prefix: string) => typeof x === 'string' && x.startsWith(prefix + '_') && /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/.test(x);
function units(value: string) {
  check(typeof value === 'string' && /^(0|[1-9]\d{0,10})\.\d{2}$/.test(value));
  return BigInt(value.replace('.', ''));
}
function amount(value: bigint) {
  check(value >= 0n);
  return String(value / 100n) + '.' + String(value % 100n).padStart(2, '0');
}
function date(value: string) {
  return typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function identity(row: Actor & Scope, scope: Scope) {
  check(row.company === scope.company && row.livemode === scope.livemode && !!row.actor.id &&
    (row.actor.type === 'user' || row.actor.type === 'api_key') && Number.isFinite(Date.parse(row.created)));
}
async function file(data: MonthlyFile | MatchingFile, trusted: string) {
  const r = data.report;
  check(hash(trusted) && data.sha256 === trusted && date(data.through) && data.through.slice(0, 7) === data.period &&
    key(data.company, 'cmp') && typeof data.livemode === 'boolean' && data.currency === 'EUR');
  check(r.period === data.period && r.through === data.through && r.company === data.company && r.livemode === data.livemode &&
    r.currency === 'EUR' && same(r.totals, data.totals) && data.bytes <= 3 * 1024 * 1024 && bytes(r).length === data.bytes);
  check(await digest(r) === trusted);
}
const empty = (): Counts => ({ count: 0, amount: 0n, matched: 0n, remaining: 0n, set_aside: 0n, partial_count: 0, unmatched_count: 0, set_aside_count: 0 });
const totals = () => ({ movements: empty(), payments: empty(), within_month: 0n, other_movements: 0n, other_payments: 0n,
  previous_movement_remaining: 0n, previous_payment_remaining: 0n });
function decimalFields<T extends Record<string, number | bigint>>(row: T) {
  return Object.fromEntries(Object.entries(row).map(([field, value]) => [field, typeof value === 'bigint' ? amount(value) : value]));
}
function finish(side: ReturnType<typeof totals>) {
  const { movements, payments, ...links } = side;
  check(links.within_month + links.other_movements === payments.matched && links.within_month + links.other_payments === movements.matched);
  return { ...decimalFields(links), movements: decimalFields(movements), payments: decimalFields(payments) };
}

function add(row: Counts, gross: bigint, matched: bigint, ignored: boolean) {
  row.count++;
  row.amount += gross;
  row.matched += matched;
  if (ignored) {
    check(!matched);
    row.set_aside += gross; row.set_aside_count++;
  } else {
    row.remaining += gross - matched;
    if (!matched) row.unmatched_count++;
    else if (matched < gross) row.partial_count++;
  }
}
function index<T>(rows: T[], id: (item: T) => string) {
  const result = new Map(rows.map(row => [id(row), row]));
  check(rows.length === result.size);
  return result;
}
function group(map: Map<string, Entry[]>, id: string, entry: Entry) {
  const list = map.get(id) ?? [];
  list.push(entry);
  map.set(id, list);
}

async function movementHistory(row: Movement, history: Entry[], payments: Map<string, Header>) {
  const full = units(row.amount);
  const links = new Map<number, Entry>();
  const { review_sha256, ...facts } = row;
  let version = 0, matched = 0n, excluded = false;
  let previous: string | null = null;
  const review = () => digest({ ...facts, version, previous_sha256: previous, matched: amount(matched), remaining: amount(full - matched),
    state: excluded ? 'excluded' : !matched ? 'unmatched' : matched === full ? 'matched' : 'partial' });
  check(full > 0n && history.length === row.version);
  for (const entry of history.sort((a, b) => a.version - b.version)) {
    const { record_sha256, ...unsigned } = entry;
    const r = entry.request;
    check(r.version === version && entry.version === version + 1 && entry.previous_sha256 === previous &&
      r.review_sha256 === await review() && record_sha256 === await digest(unsigned));
    if (r.action === 'allocate' || r.action === 'release') {
      check(!excluded && r.payment && r.payment_review_sha256 && entry.payment_version && entry.amount && units(entry.amount) > 0n);
      const cash = payments.get(r.payment);
      check(cash && cash.direction === row.direction && cash.payment.document === entry.document);
      if (r.action === 'allocate') {
        check(entry.amount === r.amount && r.reason === undefined && r.releases === undefined);
        links.set(entry.version, entry);
        matched += units(entry.amount);
      } else {
        check(r.releases && r.releases <= version && r.amount === undefined &&
          ['wrong_payment', 'duplicate', 'correction'].includes(r.reason ?? ''));
        const original = links.get(r.releases);
        check(original && original.amount === entry.amount && original.request.payment === r.payment);
        links.delete(r.releases);
        matched -= units(entry.amount);
      }
    } else {
      check(matched === 0n && r.amount === undefined && r.payment === undefined && r.payment_review_sha256 === undefined &&
        r.releases === undefined && entry.payment_version === null && entry.payment_previous_sha256 === null &&
        entry.payment_matched_after === null && entry.document === null && entry.amount === null);
      check(excluded ? r.action === 'reopen' && r.reason === 'review' :
        r.action === 'exclude' && ['outside_books', 'duplicate', 'bad_import'].includes(r.reason ?? ''));
      excluded = !excluded;
    }
    check(matched >= 0n && matched <= full && entry.matched_after === amount(matched));
    previous = record_sha256; version++;
  }
  check(review_sha256 === await digest(facts) && review_sha256 === await review());
  return { matched, excluded, links };
}

function reversalOf(posting: Posting, payments: Map<string, Header>) {
  const original = posting.action === 'record';
  check(original ? !posting.reverses && !posting.reason : posting.action === 'reverse' && posting.reverses && !posting.reversed_by);
  const reversal = original ? (posting.reversed_by ? payments.get(posting.reversed_by)?.payment : undefined) : posting;
  const first = original ? posting : payments.get(posting.reverses!)?.payment;
  if (original && !posting.reversed_by) return undefined;
  check(first && reversal && first.action === 'record' && reversal.action === 'reverse' && first.reversed_by === reversal.id &&
    reversal.reverses === first.id && first.side === reversal.side && first.document === reversal.document &&
    first.amount === reversal.amount && first.date <= reversal.date && first.version < reversal.version &&
    first.method === reversal.method && ['duplicate', 'returned', 'wrong_document', 'correction'].includes(reversal.reason ?? ''));
  return reversal;
}

async function postingHistory(row: Header, history: Entry[], payments: Map<string, Header>) {
  const { payment, direction, review_sha256, eligible } = row;
  const { reversed_by, ...initial } = payment;
  const full = units(payment.amount);
  const reversal = reversalOf(payment, payments);
  const inbound = (payment.side === 'receivable') === (payment.action === 'record');
  check(full > 0n && history.length === row.version && direction === (inbound ? 'credit' : 'debit') &&
    eligible === (!reversal || reversal.reason === 'returned'));
  let version = 0, matched = 0n;
  let previous: string | null = null;
  let returned = false;
  const review = (p: Posting, allowed: boolean) => digest({
    payment: p, direction, eligible: allowed, version, matched: amount(matched), remaining: amount(full - matched), previous_sha256: previous,
  });
  for (const entry of history.sort((a, b) => a.payment_version! - b.payment_version!)) {
    const r = entry.request;
    check(entry.payment_version === version + 1 && entry.payment_previous_sha256 === previous && entry.amount);
    check(payment.action === 'record' || eligible);
    if (!returned && r.payment_review_sha256 !== await review(initial, true)) {
      check(reversed_by && eligible);
      returned = true;
    }
    if (returned) check(r.payment_review_sha256 === await review(payment, true));
    matched += (r.action === 'allocate' ? 1n : -1n) * units(entry.amount);
    check(matched >= 0n && matched <= full && entry.payment_matched_after === amount(matched));
    previous = entry.record_sha256; version++;
  }
  const { review_sha256: _, ...current } = row;
  check((eligible || !matched) && review_sha256 === await digest(current) && review_sha256 === await review(payment, eligible));
  return matched;
}

function coverage(r: MatchingFile['report']) {
  const connected = new Set<string>();
  const links = new Map<string, Set<string>>();
  function connect(a: string, b: string) {
    for (const [source, target] of [[a, b], [b, a]] as const) {
      const nearby = links.get(source) ?? new Set<string>();
      nearby.add(target);
      links.set(source, nearby);
    }
  }
  for (const row of r.movements) if (row.date <= r.through) connected.add(row.id);
  for (const { payment } of r.payments) {
    if (payment.date <= r.through) connected.add(payment.id);
    if (payment.reverses) connect(payment.id, payment.reverses);
  }
  for (const row of r.adjustments) if (row.request.payment) connect(row.movement, row.request.payment);
  for (const id of connected) for (const neighbor of links.get(id) ?? []) connected.add(neighbor);
  check(connected.size === r.movements.length + r.payments.length);
}

/** Verify independently retained digests, the exact close's payment set and both directions of every match.
 * The monthly document and aging arithmetic are checked separately by period-close.mjs. */
export async function verifyStatementClose(monthly: MonthlyFile, expectedPeriod: string, supplement: MatchingFile, expectedStatement: string) {
  // A caller changing the objects while WebCrypto yields must not change the report being verified.
  const close = structuredClone(monthly);
  const statement = structuredClone(supplement);
  check(close.object === 'period_export' && close.report.object === 'period_report.v1' && key(close.id, 'pex'));
  check(statement.object === 'statement_export' && key(statement.id, 'stx') &&
    statement.report.object === 'statement_report.v1' && statement.report.basis === 'cash_at_close_latest_matching');
  await file(close, expectedPeriod);
  await file(statement, expectedStatement);
  const r = statement.report;
  for (const data of [statement, r]) {
    check(data.company === close.company && data.livemode === close.livemode && data.period === close.period &&
      data.through === close.through && data.period_export === close.id && data.period_sha256 === expectedPeriod &&
      data.bank_coverage_verified === false);
  }
  const bank = index(r.movements, row => row.id);
  const payments = index(r.payments, row => row.payment.id);
  const required = index(close.report.payments, row => row.id);
  const references = new Set<string>();
  const byBank = new Map<string, Entry[]>();
  const byCash = new Map<string, Entry[]>();
  for (const row of r.adjustments) {
    identity(row, r);
    check(row.object === 'statement_adjustment' && bank.has(row.movement));
    group(byBank, row.movement, row);
    if (row.request.payment) {
      check(payments.has(row.request.payment));
      group(byCash, row.request.payment, row);
    }
  }
  const start = r.period + '-01';
  const within = (value: string) => value >= start && value <= r.through;
  const result = { credit: totals(), debit: totals() };
  let later_movements = 0, later_payments = 0;
  for (const row of payments.values()) {
    const { reversed_by: _, ...payment } = row.payment;
    identity(payment, r);
    check(payment.object === 'payment' && key(payment.id, 'pay') && date(payment.date) &&
      (payment.side === 'receivable' ? key(payment.document, 'inv') : payment.side === 'payable' && key(payment.document, 'pur')));
    const matched = await postingHistory(row, byCash.get(payment.id) ?? [], payments);
    if (payment.date > r.through) { later_payments++; continue; }
    check(same(required.get(payment.id), payment));
    required.delete(payment.id);
    const side = result[row.direction];
    if (within(payment.date)) add(side.payments, units(payment.amount), matched, !row.eligible);
    else if (row.eligible) side.previous_payment_remaining += units(payment.amount) - matched;
  }
  check(!required.size);
  for (const row of bank.values()) {
    identity(row, r);
    const ref = row.account + '/' + row.reference_sha256;
    check(row.object === 'statement_movement' && key(row.id, 'stm') && date(row.date) && row.currency === 'EUR' &&
      (row.direction === 'credit' || row.direction === 'debit') && /^[a-z][a-z0-9-]{0,11}$/.test(row.account) &&
      !references.has(ref) && hash(row.reference_sha256) && hash(row.evidence_sha256));
    references.add(ref);
    const { matched, excluded, links } = await movementHistory(row, byBank.get(row.id) ?? [], payments);
    const side = result[row.direction];
    if (within(row.date)) add(side.movements, units(row.amount), matched, excluded);
    else if (row.date > r.through) later_movements++;
    else if (!excluded) side.previous_movement_remaining += units(row.amount) - matched;
    for (const entry of links.values()) {
      const payment = payments.get(entry.request.payment!)!;
      check(payment.eligible);
      const value = units(entry.amount!);
      if (within(row.date) && within(payment.payment.date)) side.within_month += value;
      else if (within(row.date)) side.other_payments += value;
      else if (within(payment.payment.date)) side.other_movements += value;
    }
  }
  coverage(r);
  const calculated = { credit: finish(result.credit), debit: finish(result.debit), later_movements, later_payments };
  check(same(r.totals, calculated));
  return calculated;
}
