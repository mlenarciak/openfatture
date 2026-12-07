/**
 * Provider rate budgets and the send queue (plan §4.2.5, ADR-0007, API-06). Pure functions over states the
 * core keeps in DynamoDB (PR-35): token buckets, the drain order, fair share, and the `scheduled_for` estimate
 * behind `429 sdi_deadline_at_risk`.
 *
 * - Buckets are enforced **globally**, although Aruba states several limits per IP: strictly more conservative,
 *   and no NAT gateway is needed. On an Aruba HTTP 429 the bucket **stops** for a whole window and is never
 *   retried with backoff, because every request extends Aruba's leaky-bucket TTL.
 * - `send` is never refused for budget: it queues. The queue drains by priority class, then **legal deadline**
 *   (`transmissionDeadline` of `@openfatture/domain`; deadlines still ahead first, then those already passed),
 *   then the oldest `Data`.
 * - Fair share (`planDrain`): items due by `due_by` go first, one company at a time in turn; then, while other
 *   companies wait, a company gets at most 20% of the hourly budget; budget nobody else can use is not left idle.
 * - `estimateSend()` gives `scheduled_for` from the queue position and every bucket a send consumes, and
 *   `at_risk` when a send that is on time now would, at `scheduled_for` plus the adapter allowance (FISC-10), pass
 *   the legal deadline: the only case `send` is refused. A send already late is accepted (`late`).
 * - Only real clocks feed the buckets: a sandbox clock never touches `RATE#`.
 */
import { addDays, todayInRome, transmissionDeadline, type CivilDate, type RulePack } from '@openfatture/domain';

export type BucketName = 'auth' | 'upload' | 'search-out' | 'search-in' | 'notif-out' | 'notif-in' | 'download' | 'download-bytes' | 'annual';

/** `rolling`: `limit` per `window_ms`, refilled continuously. `calendar`: `limit` per Europe/Rome day or year. */
export type BucketSpec =
  | { readonly name: BucketName; readonly kind: 'rolling'; readonly limit: number; readonly window_ms: number }
  | { readonly name: BucketName; readonly kind: 'calendar'; readonly limit: number; readonly period: 'day' | 'year' };

export interface BucketState {
  readonly tokens: number;
  readonly updated_at: number;
  /** Calendar buckets: the day (`YYYY-MM-DD`) or year (`YYYY`) the tokens belong to. */
  readonly period?: string;
  /** Set after a provider 429: nothing is taken before this instant. */
  readonly stopped_until?: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An Aruba Premium tier: invoices per hour and per year. Tier 0 is assumed until Aruba answers (Q-1). */
export interface ArubaTier { readonly hourly: number; readonly annual: number }
export const ARUBA_TIER_0: ArubaTier = Object.freeze({ hourly: 60, annual: 10_000 });
export const ARUBA_LIMITS_SOURCE_URL = 'https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html';

/**
 * The Aruba buckets of plan §4.2.5 [R:aruba-api §5]; `null`: an account without a tier, 30 uploads a minute and no
 * annual limit. Where Aruba is unclear the reading is the conservative one: 50 MB of downloads a day in decimal
 * megabytes, and the annual quota on the calendar year (Aruba does not say calendar or contract year; Q-1).
 */
export function arubaBuckets(tier: ArubaTier | null = ARUBA_TIER_0): readonly BucketSpec[] {
  const rolling = (name: BucketName, limit: number, window_ms: number): BucketSpec => ({ name, kind: 'rolling', limit, window_ms });
  const specs: BucketSpec[] = [
    rolling('auth', 1, MINUTE),
    tier ? rolling('upload', tier.hourly, HOUR) : rolling('upload', 30, MINUTE),
    rolling('search-out', 12, MINUTE), rolling('search-in', 12, MINUTE), rolling('notif-out', 12, MINUTE), rolling('notif-in', 12, MINUTE),
    { name: 'download', kind: 'calendar', limit: 100, period: 'day' },
    { name: 'download-bytes', kind: 'calendar', limit: 50_000_000, period: 'day' },
    ...(tier ? [{ name: 'annual', kind: 'calendar', limit: tier.annual, period: 'year' } as const] : []),
  ];
  return Object.freeze(specs.map(spec => Object.freeze(spec)));
}

/** Refuses a bucket that could never refill: an integer limit of at least 1, a window of at least 1 ms. */
export function assertBucketSpec(spec: BucketSpec): void {
  if (!Number.isInteger(spec.limit) || spec.limit < 1) throw new RangeError(`Bucket ${spec.name}: the limit must be an integer of at least 1`);
  if (spec.kind === 'rolling' && !(Number.isFinite(spec.window_ms) && spec.window_ms >= 1)) throw new RangeError(`Bucket ${spec.name}: the window must be at least 1 ms`);
}

type CalendarSpec = Extract<BucketSpec, { kind: 'calendar' }>;
const PERIOD = { day: /^\d{4}-\d{2}-\d{2}$/, year: /^\d{4}$/ } as const;

const periodOf = (spec: CalendarSpec, now: number) => {
  const day = todayInRome(new Date(now));
  return spec.period === 'day' ? day : day.slice(0, 4);
};

/** The instant a Europe/Rome civil date starts (offsets are whole hours: +01:00 or +02:00). */
function romeMidnight(date: CivilDate): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  let instant = Date.UTC(year, month - 1, day) - 2 * HOUR;
  for (let step = 0; step < 4; step++, instant += HOUR) if (todayInRome(new Date(instant)) === date) return instant;
  throw new RangeError(`No Rome midnight for ${date}`);
}

/** The start of the period `ahead` periods after `period`. */
function periodStart(spec: CalendarSpec, period: string, ahead: number): number {
  if (!PERIOD[spec.period].test(period)) throw new RangeError(`Bucket ${spec.name}: not a ${spec.period}: ${period}`);
  return romeMidnight(spec.period === 'day' ? addDays(period as CivilDate, ahead) : `${Number(period) + ahead}-01-01` as CivilDate);
}

export const fullBucket = (spec: BucketSpec, now: number): BucketState => ({ tokens: spec.limit, updated_at: now, ...(spec.kind === 'calendar' ? { period: periodOf(spec, now) } : {}) });

/**
 * The state at `now`: rolling buckets refill; calendar buckets start over in a later period. A state written by a
 * clock that ran ahead never freezes the bucket (`updated_at` is capped at `now`), and a clock that runs behind never
 * moves a calendar period back.
 */
export function refill(spec: BucketSpec, state: BucketState, now: number): BucketState {
  assertBucketSpec(spec);
  const base = state.updated_at > now ? { ...state, updated_at: now } : state;
  if (spec.kind === 'calendar') {
    const period = periodOf(spec, now);
    if (base.period !== undefined && PERIOD[spec.period].test(base.period) && period <= base.period) return base;
    return { ...fullBucket(spec, now), ...(base.stopped_until ? { stopped_until: base.stopped_until } : {}) };
  }
  if (now <= base.updated_at) return base;
  return { ...base, tokens: Math.min(spec.limit, base.tokens + ((now - base.updated_at) * spec.limit) / spec.window_ms), updated_at: now };
}

/** When `count` tokens will have been there to take, one after another, from `state` at its `updated_at`. */
export function drainAt(spec: BucketSpec, state: BucketState, count: number): number {
  assertBucketSpec(spec);
  const stop = state.stopped_until ?? 0;
  if (state.tokens >= count) return Math.max(state.updated_at, stop);
  const missing = count - state.tokens;
  if (spec.kind === 'rolling') return Math.max(state.updated_at + Math.ceil((missing * spec.window_ms) / spec.limit), stop);
  return Math.max(periodStart(spec, state.period ?? periodOf(spec, state.updated_at), Math.ceil(missing / spec.limit)), stop);
}

/** When a single take of `count` tokens can succeed (`undefined`: never, the count exceeds the limit). */
export const readyAt = (spec: BucketSpec, state: BucketState, count = 1): number | undefined => (count > spec.limit ? undefined : drainAt(spec, state, count));

export type TakeResult = { readonly ok: true; readonly state: BucketState } | { readonly ok: false; readonly state: BucketState; readonly retry_at?: number };

/** Takes `count` tokens, or says when to try again. */
export function take(spec: BucketSpec, state: BucketState, now: number, count = 1): TakeResult {
  const current = refill(spec, state, now);
  const stopped = current.stopped_until !== undefined && now < current.stopped_until;
  if (!stopped && current.tokens >= count) {
    const { stopped_until: _cleared, ...rest } = current;
    return { ok: true, state: { ...rest, tokens: current.tokens - count } };
  }
  const retry_at = readyAt(spec, current, count);
  return { ok: false, state: current, ...(retry_at !== undefined ? { retry_at } : {}) };
}

/** After a provider 429: empty the bucket and stop it for one whole window (a day or year for calendar buckets). */
export function stopBucket(spec: BucketSpec, state: BucketState, now: number): BucketState {
  const current = refill(spec, state, now);
  const until = spec.kind === 'rolling' ? now + spec.window_ms : periodStart(spec, current.period ?? periodOf(spec, now), 1);
  return { ...current, tokens: 0, stopped_until: until };
}

/** When `count` sends, each taking one token from every bucket, will all have gone out. */
function jointDrainAt(buckets: readonly { readonly spec: BucketSpec; readonly state: BucketState }[], now: number, count: number): number {
  let states = buckets.map(({ spec, state }) => refill(spec, state, now));
  let at = now;
  for (let left = count, steps = 0; left > 0; steps++) {
    if (steps > count + 1_000) throw new RangeError('The estimate does not converge');
    at = Math.max(at, ...buckets.map(({ spec }, index) => drainAt(spec, states[index]!, 1)));
    states = buckets.map(({ spec }, index) => refill(spec, states[index]!, at));
    const sent = Math.max(1, Math.min(left, ...states.map(state => Math.floor(state.tokens + 1e-9))));
    states = states.map(({ stopped_until: _cleared, ...state }) => ({ ...state, tokens: state.tokens - sent }));
    left -= sent;
  }
  return at;
}

// ---------------------------------------------------------------------------------------------
// The send queue
// ---------------------------------------------------------------------------------------------

/** Priority classes, first drained first (plan §4.2.5). */
export const PRIORITIES = ['user_send', 'callback_confirmation', 'status_reconciliation', 'inbound_sweep', 'backfill'] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface QueueItem {
  readonly id: string;
  readonly company: string;
  readonly priority: Priority;
  /** The transmission deadline (`sendQueueItem`), when the document has one. */
  readonly deadline?: CivilDate;
  /** The document `Data`. */
  readonly date?: CivilDate;
  readonly enqueued_at: number;
}

/**
 * A file SdI rejected may be sent again within 5 days of the rejection with its original number and date, and then
 * counts as on time [circ. AdE 13/E/2018, q. 1.6].
 */
export const NS_RESEND_GRACE = Object.freeze({
  days: 5,
  source_url: 'https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d',
});

/**
 * A queue item for a send, with its deadline: the legal one from the rule pack, or, for a resend after an NS, the
 * later of that and the rejection day plus `NS_RESEND_GRACE`. Self-invoices (TD17, TD18, TD19) get their deadline
 * with PR-49, which adds them; until then they have none.
 */
export function sendQueueItem(input: {
  readonly id: string; readonly company: string; readonly document_type: string; readonly date: CivilDate; readonly enqueued_at: number; readonly rules: RulePack;
  /** The day SdI rejected the previous attempt, for a resend with the original number and date. */
  readonly rejected_on?: CivilDate;
}): QueueItem {
  const legal = transmissionDeadline(input.document_type, input.date, input.rules);
  const grace = legal !== undefined && input.rejected_on !== undefined ? addDays(input.rejected_on, NS_RESEND_GRACE.days) : undefined;
  const deadline = grace !== undefined && grace > legal! ? grace : legal;
  return { id: input.id, company: input.company, priority: 'user_send', date: input.date, enqueued_at: input.enqueued_at, ...(deadline ? { deadline } : {}) };
}

function priorityRank(priority: string): number {
  const rank = (PRIORITIES as readonly string[]).indexOf(priority);
  if (rank < 0) throw new RangeError(`Unknown queue priority: ${priority}`);
  return rank;
}

/** 0: a deadline still ahead; 1: a deadline already passed (it can no longer be met, so it does not jump the line); 2: none. */
const urgency = (item: QueueItem, today: CivilDate) => (item.deadline === undefined ? 2 : item.deadline < today ? 1 : 0);
const compareOptional = (a: string | undefined, b: string | undefined) => (a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a < b ? -1 : 1);

/** The drain order on `today`: priority, deadlines still ahead (earliest first), deadlines passed, none; oldest `Data`; first come. */
export function queueOrder(today: CivilDate): (a: QueueItem, b: QueueItem) => number {
  return (a, b) => priorityRank(a.priority) - priorityRank(b.priority) || urgency(a, today) - urgency(b, today) || compareOptional(a.deadline, b.deadline)
    || compareOptional(a.date, b.date) || a.enqueued_at - b.enqueued_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export interface DrainOptions {
  /** Europe/Rome civil date of the drain. */
  readonly today: CivilDate;
  /** Tokens available now in the bucket the items consume. */
  readonly available: number;
  readonly hourly_limit: number;
  /** Items each company sent in the last hour. */
  readonly served_last_hour?: Readonly<Record<string, number>>;
  /** Items whose deadline falls from `today` to this day go first, one company at a time in turn. */
  readonly due_by?: CivilDate;
  /** Default 0.2: no company takes more than 20% of an hour while others wait. */
  readonly max_share?: number;
}

/** The items to send now, in order. */
export function planDrain(queue: readonly QueueItem[], options: DrainOptions): QueueItem[] {
  const ordered = [...queue].sort(queueOrder(options.today));
  const limit = Math.max(0, Math.floor(options.available));
  const cap = Math.max(1, Math.floor(options.hourly_limit * (options.max_share ?? 0.2)));
  const served = new Map(Object.entries(options.served_last_hour ?? {}));
  const picked: QueueItem[] = [];
  const taken = new Set<QueueItem>();
  const pick = (item: QueueItem) => {
    picked.push(item);
    taken.add(item);
    served.set(item.company, (served.get(item.company) ?? 0) + 1);
  };

  // 1. Due items, one company at a time in turn: a company cannot crowd others out by dating its documents early.
  const due = new Map<string, QueueItem[]>();
  for (const item of ordered) {
    if (urgency(item, options.today) === 0 && options.due_by !== undefined && item.deadline! <= options.due_by) due.set(item.company, [...(due.get(item.company) ?? []), item]);
  }
  for (let round = 0, more = true; more && picked.length < limit; round++) {
    more = false;
    for (const items of due.values()) {
      if (picked.length >= limit) break;
      if (items[round]) (pick(items[round]!), more = true);
    }
  }

  // 2. The rest in order, a company capped at `cap` an hour while a company under the cap waits.
  const pending = new Map<string, number>();
  for (const item of ordered) if (!taken.has(item)) pending.set(item.company, (pending.get(item.company) ?? 0) + 1);
  const underCap = (company: string) => (served.get(company) ?? 0) < cap;
  for (const item of ordered) {
    if (picked.length >= limit) break;
    if (taken.has(item)) continue;
    const othersWait = [...pending].some(([company, count]) => company !== item.company && count > 0 && underCap(company));
    if (!underCap(item.company) && othersWait) continue;
    pick(item);
    pending.set(item.company, pending.get(item.company)! - 1);
  }

  // 3. Budget nobody else can use now goes to the items still waiting, in order.
  for (const item of ordered) {
    if (picked.length >= limit) break;
    if (!taken.has(item)) pick(item);
  }
  return picked;
}

export interface SendEstimate {
  /** When the item should go out (ISO): its queue position drained through every bucket it consumes. */
  readonly scheduled_for: string;
  /** The expected reception day: `scheduled_for` plus the adapter allowance. */
  readonly expected_by: CivilDate;
  readonly deadline?: CivilDate;
  /** On time if sent now, late at `scheduled_for`: `429 sdi_deadline_at_risk`, `retryable: false`. */
  readonly at_risk: boolean;
  /** Already late now: accepted, with a warning; queueing cannot make it worse. */
  readonly late: boolean;
}

/**
 * The `scheduled_for` estimate of a queued item (API-06): its position in the drain order and the time every bucket
 * a send consumes (upload, annual) needs to free that many tokens together. Fair share can only bring an item
 * forward, so the estimate does not model it.
 */
export function estimateSend(input: {
  readonly item: QueueItem;
  readonly queue: readonly QueueItem[];
  readonly buckets: readonly { readonly spec: BucketSpec; readonly state: BucketState }[];
  readonly now: number;
  readonly allowance_days: number;
}): SendEstimate {
  const today = todayInRome(new Date(input.now));
  const order = queueOrder(today);
  const position = input.queue.filter(other => other.id !== input.item.id && order(other, input.item) < 0).length + 1;
  const at = jointDrainAt(input.buckets, input.now, position);
  const deadline = input.item.deadline;
  const expected_by = addDays(todayInRome(new Date(at)), input.allowance_days);
  const late = deadline !== undefined && addDays(today, input.allowance_days) > deadline;
  return { scheduled_for: new Date(at).toISOString(), expected_by, ...(deadline ? { deadline } : {}), at_risk: deadline !== undefined && !late && expected_by > deadline, late };
}
