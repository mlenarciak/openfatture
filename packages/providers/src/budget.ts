/**
 * Provider rate budgets and the send queue (plan §4.2.5, ADR-0007, API-06). Pure functions over states the
 * core keeps in DynamoDB (PR-35): token buckets, the drain order, fair share, and the `scheduled_for` estimate
 * behind `429 sdi_deadline_at_risk`.
 *
 * - Buckets are enforced **globally**, although Aruba states several limits per IP: strictly more conservative,
 *   and no NAT gateway is needed. On an Aruba HTTP 429 the bucket **stops** for a whole window and is never
 *   retried with backoff, because every request extends Aruba's leaky-bucket TTL.
 * - `send` is never refused for budget: it queues. The queue drains by priority class, then **legal deadline**
 *   (`transmissionDeadline` of `@openfatture/domain`): deadlines from today on, earliest first, then deadlines already
 *   passed, then none; then the oldest `Data`. The adapter allowance is a worst case for the warnings (`late`,
 *   `at_risk`), not a reason to send an invoice due today after one due later.
 * - Fair share (`planDrain`): items due by `due_by` go first, day by day, one company at a time in turn (the company
 *   served least this hour first); then, within each priority class, while another company waits a company gets at
 *   most 20% of the hourly budget, and the class uses what is left before the next class; budget nobody else can use
 *   is not left idle. Linear in the queue after the sort. A flood of invoices from one company is bounded at
 *   admission (the API's per-company limits, PR-35), not here.
 * - `estimateSend()` gives `scheduled_for` from the item's place in that drain and every bucket a send consumes, and
 *   `at_risk` when a send that can be on time now would, at `scheduled_for` plus the adapter allowance (FISC-10), pass
 *   the legal deadline: the only case `send` is refused. A send that can no longer be on time is accepted (`late`).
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
  // A corrupt record fails closed: no tokens.
  const sane = Number.isFinite(state.tokens) && Number.isFinite(state.updated_at) ? state : { ...state, tokens: 0, updated_at: Number.isFinite(state.updated_at) ? state.updated_at : now };
  const base = sane.updated_at > now ? { ...sane, updated_at: now } : sane;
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

/**
 * When `count` sends, each taking one token from every bucket, will all have gone out. Calendar buckets are taken period
 * by period: within one, the rolling buckets set the pace. The loop runs once per calendar period crossed.
 */
function jointDrainAt(buckets: readonly { readonly spec: BucketSpec; readonly state: BucketState }[], now: number, count: number): number {
  let states = buckets.map(({ spec, state }) => refill(spec, state, now));
  let at = now;
  let left = count;
  for (;;) {
    // As many sends as every calendar bucket has tokens for now (at least one, once they are all ready).
    at = Math.max(at, ...buckets.map(({ spec }, index) => drainAt(spec, states[index]!, 1)));
    states = buckets.map(({ spec }, index) => refill(spec, states[index]!, at));
    const room = Math.min(left, ...buckets.flatMap(({ spec }, index) => (spec.kind === 'calendar' ? [Math.max(1, Math.floor(states[index]!.tokens + 1e-9))] : [])));
    // The rolling buckets pace those sends.
    const done = Math.max(at, ...buckets.map(({ spec }, index) => (spec.kind === 'rolling' ? drainAt(spec, states[index]!, room) : at)));
    left -= room;
    if (left <= 0) return done;
    states = buckets.map(({ spec }, index) => {
      // The sends took the tokens as they came: nothing is owed afterwards.
      const { stopped_until: _cleared, ...state } = refill(spec, states[index]!, done);
      return { ...state, tokens: Math.max(0, state.tokens - room) };
    });
    at = done;
  }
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
 * counts as on time, if the rejected file itself was sent on time [circ. AdE 13/E/2018, q. 1.6].
 */
export const NS_RESEND_GRACE = Object.freeze({
  days: 5,
  source_url: 'https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d',
});

/**
 * A queue item for a send, with its deadline: the legal one from the rule pack, or, for a resend after an NS of a file
 * sent on time, the later of that and the rejection day plus `NS_RESEND_GRACE`. Self-invoices (TD17, TD18, TD19) get
 * their deadline with PR-49, which adds them; until then they have none.
 */
export function sendQueueItem(input: {
  readonly id: string; readonly company: string; readonly document_type: string; readonly date: CivilDate; readonly enqueued_at: number; readonly rules: RulePack;
  /** For a resend with the original number and date: the rejected file's reception at SdI (`DataOraRicezione`) and the rejection day. */
  readonly rejected?: { readonly sent_on: CivilDate; readonly rejected_on: CivilDate };
}): QueueItem {
  const legal = transmissionDeadline(input.document_type, input.date, input.rules);
  const grace = legal !== undefined && input.rejected !== undefined && input.rejected.sent_on <= legal ? addDays(input.rejected.rejected_on, NS_RESEND_GRACE.days) : undefined;
  const deadline = grace !== undefined && grace > legal! ? grace : legal;
  return { id: input.id, company: input.company, priority: 'user_send', date: input.date, enqueued_at: input.enqueued_at, ...(deadline ? { deadline } : {}) };
}

/** An unknown priority (a corrupt record) drains last rather than stopping the drain for everyone. */
function priorityRank(priority: string): number {
  const rank = (PRIORITIES as readonly string[]).indexOf(priority);
  return rank < 0 ? PRIORITIES.length : rank;
}

/** 0: a deadline from today on; 1: one already passed (it does not jump the line); 2: none. */
function urgency(item: QueueItem, today: CivilDate): 0 | 1 | 2 {
  if (item.deadline === undefined) return 2;
  return item.deadline < today ? 1 : 0;
}
const compareOptional = (a: string | undefined, b: string | undefined) => (a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a < b ? -1 : 1);

/** The drain order on `today`: priority, deadlines from today on (earliest first), deadlines passed, none; oldest `Data`; first come. */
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
  /** Items whose deadline falls from today to this day go first. Set it to cover the deadlines the worker must meet. */
  readonly due_by?: CivilDate;
  /** Default 0.2: no company takes more than 20% of an hour while others wait. */
  readonly max_share?: number;
}

/** The items to send now, in order. */
export function planDrain(queue: readonly QueueItem[], options: DrainOptions): QueueItem[] {
  const ordered = [...queue].sort(queueOrder(options.today));
  const limit = Number.isFinite(options.available) ? Math.max(0, Math.floor(options.available)) : 0;
  const cap = Math.max(1, Math.floor((Number.isFinite(options.hourly_limit) ? options.hourly_limit : 0) * (options.max_share ?? 0.2)));
  const served = new Map(Object.entries(options.served_last_hour ?? {}).filter(([, count]) => Number.isFinite(count)));
  const servedBy = (company: string) => served.get(company) ?? 0;
  const picked: QueueItem[] = [];
  const taken = new Set<QueueItem>();
  const pick = (item: QueueItem) => {
    picked.push(item);
    taken.add(item);
    served.set(item.company, servedBy(item.company) + 1);
  };

  // 1. Due items, day by day: within a day one company at a time in turn, the company served least this hour first.
  //    A company cannot crowd others out, and an item due today never waits for one due later.
  const days = new Map<string, Map<string, QueueItem[]>>();
  for (const item of ordered) {
    if (options.due_by === undefined || urgency(item, options.today) !== 0 || item.deadline! > options.due_by) continue;
    const day = days.get(item.deadline!) ?? days.set(item.deadline!, new Map()).get(item.deadline!)!;
    const items = day.get(item.company) ?? day.set(item.company, []).get(item.company)!;
    items.push(item);
  }
  for (const day of [...days.keys()].sort()) {
    let turns = [...days.get(day)!.entries()].sort(([a], [b]) => servedBy(a) - servedBy(b)).map(([, items]) => items);
    // Each round drops the companies that have nothing left, so the pass is linear in the due items.
    for (let round = 0; turns.length > 0 && picked.length < limit; round++) {
      for (const items of turns) {
        if (picked.length >= limit) break;
        pick(items[round]!);
      }
      turns = turns.filter(items => items.length > round + 1);
    }
    if (picked.length >= limit) return picked;
  }

  // 2. The rest, class by class: a company at its cap waits while a company under the cap waits in the same class.
  for (let start = 0; start < ordered.length && picked.length < limit;) {
    let end = start;
    while (end < ordered.length && priorityRank(ordered[end]!.priority) === priorityRank(ordered[start]!.priority)) end++;
    const pending = new Map<string, number>();
    for (let index = start; index < end; index++) if (!taken.has(ordered[index]!)) pending.set(ordered[index]!.company, (pending.get(ordered[index]!.company) ?? 0) + 1);
    let waitingUnderCap = [...pending].filter(([company, count]) => count > 0 && servedBy(company) < cap).length;
    for (let index = start; index < end && picked.length < limit; index++) {
      const item = ordered[index]!;
      if (taken.has(item)) continue;
      const under = servedBy(item.company) < cap;
      if (!under && waitingUnderCap > 0) continue;
      pick(item);
      const left = pending.get(item.company)! - 1;
      pending.set(item.company, left);
      // The company stops counting as waiting under the cap when it runs out of items or reaches the cap.
      if (under && (left === 0 || servedBy(item.company) >= cap)) waitingUnderCap--;
    }
    // Nobody under the cap waits in this class any more: its capped items go before the next class.
    for (let index = start; index < end && picked.length < limit; index++) if (!taken.has(ordered[index]!)) pick(ordered[index]!);
    start = end;
  }

  // 3. Budget nobody else can use now goes to the items still waiting, in order.
  for (const item of ordered) {
    if (picked.length >= limit) break;
    if (!taken.has(item)) pick(item);
  }
  return picked;
}

export interface SendEstimate {
  /** When the item should go out (ISO): its place in the drain, through every bucket it consumes. */
  readonly scheduled_for: string;
  /** The expected reception day: `scheduled_for` plus the adapter allowance. */
  readonly expected_by: CivilDate;
  readonly deadline?: CivilDate;
  /** Can be on time if sent now, late at `scheduled_for`: `429 sdi_deadline_at_risk`, `retryable: false`. */
  readonly at_risk: boolean;
  /** Can no longer be on time: accepted, with a warning; queueing cannot make it worse. */
  readonly late: boolean;
}

/**
 * The `scheduled_for` estimate of a queued item (API-06): its place in the drain (`planDrain` with the same options,
 * when given; else the drain order) and the time every bucket a send consumes (upload, annual) needs to free that
 * many tokens together.
 */
export function estimateSend(input: {
  readonly item: QueueItem;
  readonly queue: readonly QueueItem[];
  readonly buckets: readonly { readonly spec: BucketSpec; readonly state: BucketState }[];
  readonly now: number;
  readonly allowance_days: number;
  /** The fair-share options of the worker's drain, to place the item as `planDrain` would (one drain, no hourly reset). */
  readonly drain?: Omit<DrainOptions, 'today' | 'available'>;
}): SendEstimate {
  const today = todayInRome(new Date(input.now));
  const others = input.queue.filter(other => other.id !== input.item.id);
  const position = input.drain
    ? planDrain([...others, input.item], { ...input.drain, today, available: others.length + 1 }).indexOf(input.item) + 1
    : others.filter(other => queueOrder(today)(other, input.item) < 0).length + 1;
  const at = jointDrainAt(input.buckets, input.now, position);
  const deadline = input.item.deadline;
  const expected_by = addDays(todayInRome(new Date(at)), input.allowance_days);
  const late = deadline !== undefined && addDays(today, input.allowance_days) > deadline;
  return { scheduled_for: new Date(at).toISOString(), expected_by, ...(deadline ? { deadline } : {}), at_risk: deadline !== undefined && !late && expected_by > deadline, late };
}
