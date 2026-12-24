/**
 * The unit of work (plan §4.4 "Transactional outbox", ARCH-04): every business write that changes observable state
 * commits its entity items together with an `EVT#` item, an `AUD#` audit item and, when one applies, the `IDEMP#`
 * record, in one `TransactWriteItems`. Either all of them are written or none.
 *
 * It also holds the write side of tenant isolation (§5.1, §5.2):
 * - every operation targets one of the scope's zones (`writeZone`), with exactly the stamp of its zone; an update
 *   without one, or any update or non-creating put of the company or account item (`META`, the account `PROFILE`),
 *   applies to an existing item only; an API key, binding or verification (whose key names no mode) is put only on an
 *   absent key and never restamped (deleting it and putting the ID again makes a new item);
 * - the company and account partitions hold only their §4.5 items, the company and account items with their own `id`;
 *   index attributes stay in the item's own lists and queues;
 * - company settings and account changes need the matching `administer` capability, granted by the handler after its
 *   role check; owner-only actions (§5.2: live activation, bindings, deletion) and the credential-to-capability
 *   mapping stay with the handlers (v1/authz.ts); an account's operator flags (`platform_pilot`) are a system actor's,
 *   and `sandbox_only` is never changed after creation;
 * - a test-mode unit never changes what live reads: beyond its own partition and profile it only creates, with the
 *   company (§4.7), or its own API keys; a developer sandbox's test unit (`sandbox`, no live partition) also changes
 *   its company items, on the condition that the company is a sandbox;
 * - an API key never does what §5.2 reserves to people; global guards are live-mode only, and `VATCLAIM#` is written
 *   by a system actor (the verification worker);
 * - business operations never write `EVT#` or `AUD#` (the unit writes its own, queued in `UNDISP#` until the stream
 *   router dispatches them, ADR-0028) nor put items in `UNDISP#`; only expiring items carry a `ttl`;
 * - a check reads only what the scope may read; each operation has one kind and is copied when added;
 * - the commit checks that the company belongs to the scope's account.
 */
import { checkOp, ConditionFailedError, InvalidRequestError, MAX_TRANSACTION_ITEMS, opKey, TransactionConflictError, when, type Changes, type Condition, type Item, type Key, type KeyValueStore, type Value, type WriteOp } from '@openfatture/storage';
import { isEventType, type EventType } from '../events/types.js';
import { ulid } from '../v1/context.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastUlid = '';
/**
 * ULIDs that only grow within the process, so the events of two commits in one millisecond (a send that finalizes,
 * the in-process worker) list in the order they were committed: a ULID not above the last one is the last one + 1.
 */
export function monotonicUlid(now: number): string {
  let next = ulid(now);
  if (next <= lastUlid) {
    const chars = lastUlid.split('');
    for (let index = chars.length - 1; index >= 0; index--) {
      const value = CROCKFORD.indexOf(chars[index]!) + 1;
      if (value < 32) { chars[index] = CROCKFORD[value]!; break; }
      chars[index] = '0';
    }
    next = chars.join('');
  }
  lastUlid = next;
  return next;
}
import { guardSessionMutation, sessionGrant, SessionGrantChanged } from './session-grant.js';
import { creationZone, OPERATOR_SK } from './creation-keys.js';
import { InvalidKeyError, keys, LIST_TYPES, undispatched, WORK_SHARDS, writeZone as keyZone, type WriteZone as KeyZone } from './keys.js';
import { assertIssued, OBJECT_ID, sharedStamp, stampOf, type TenantScope, type TenantStamp } from './scope.js';
import { grantCondition, INSTALLATION_ID } from './installations.js';
import { credentialMutation, type CredentialCommand } from './credentials.js';
import { teamMutation, type TeamCommand, type AccessMutation } from './team.js';
import { ttlFor } from './ttl.js';

/**
 * keys.ts's zones, plus two of a company creation (`POST /v1/companies`, PR-25: no company exists yet): its idempotency
 * record, and the guard a user's first own account is created under.
 */
type WriteZone = KeyZone | 'creation_idempotency' | 'account_creation';
const writeZone = (scope: TenantScope, key: Key): WriteZone => creationZone(scope, key) ?? keyZone(scope, key);

/** Who acted (§4.9 "Audit log"): a user `sub`, an API key (with its agent flag), or a named system process. */
export type Actor = { type: 'user'; subject: string } | { type: 'api_key'; key: string; agent: boolean; installation?: string } | { type: 'system'; name: string };
export interface EventInput {
  /** `invoice.finalized`, `company.created`, … (§4.4, events/types.ts). */
  readonly type: EventType;
  /** The snapshot-lite: the object without its lines (§3.3). */
  readonly object: Readonly<Record<string, Value>>;
}
export interface AuditInput { readonly action: string; readonly target: string; readonly details?: Readonly<Record<string, Value>> }

/** A labelled operation failed its condition: `labels` name them (a guard's label maps to a 409, for example). */
export class UnitOfWorkConflict extends Error {
  override name = 'UnitOfWorkConflict';
  constructor(readonly labels: readonly string[]) { super(`Unit of work conflict: ${labels.join(', ')}`); }
}

/**
 * What a unit may administer beyond its mode partition (§5.2): `company`, the company's metadata, members,
 * invitations, keys and bindings, the live profile, and from a live unit the test profile; `account`, also the
 * account, its memberships and links, and the other mode's partition (company creation seeds both, §4.7). Handlers
 * pass it only after the role check, per unit.
 */
export type Administration = 'company' | 'account';
export interface UnitOfWorkOptions {
  administer?: Administration;
  /**
   * The scope is a test unit of a developer sandbox (`sandbox_only`), which has no live partition: it may change its
   * company items like a live unit, on the condition, checked at commit, that the company is a sandbox (PR-25).
   */
  sandbox?: boolean;
  clock?: () => number;
  newId?: (prefix: string, now: number) => string;
  /** Waits between attempts after a TransactionConflict (default: 25–100 ms times the attempt, with jitter). */
  backoff?: (attempt: number) => Promise<void>;
}
const MAX_EVENT_OBJECT_BYTES = 16 * 1024;
/** Events one commit may write, in order (a change that passes several states at once). */
export const MAX_EVENTS = 4;
/** Job items (§4.4): the only items a unit commits without an event, as a job request. */
const JOB = /^JOB#/;
/** An audit record's action, target and details as JSON, so its archive line (ADR-0028) always fits an item. */
const MAX_AUDIT_BYTES = 16 * 1024;
/** Room left in the 100-item transaction for the event, the audit record, the idempotency record and the company check. */
export const MAX_BUSINESS_OPERATIONS = 96;
const ATTEMPTS = 3;
const sameKey = (a: Key, b: Key) => a.pk === b.pk && a.sk === b.sk;
const stampKeys = (stamp: unknown) => stamp && typeof stamp === 'object' && !Array.isArray(stamp) ? stamp as Record<string, unknown> : {};
/** Stamps compared field by field, whatever the property order, with no other own field. */
const sameStamp = (a: unknown, b: TenantStamp) => ['account', 'company', 'mode'].every(name => stampKeys(a)[name] === (b as Record<string, unknown>)[name]) && Object.keys(stampKeys(a)).every(name => Object.hasOwn(b, name));
const INDEX_ATTRIBUTES = new Set(['gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk']);
/**
 * The work queues business operations may put mode items in (`gsi2`); operator queues (`operatorQueue`,
 * OPERATOR_QUEUES) only from a live unit. `UNDISP#` is the unit's own, on its event and audit record (ADR-0028).
 */
const WORK_QUEUE = new RegExp(`^(DUE|OPEN|RECUR|WHALERT)#[0-${WORK_SHARDS - 1}]$`);
/** The mode items each work queue holds (§4.5 AP17, AP18). */
const WORK_ITEMS = { WHALERT: /^WAS#[0-9a-f]{64}$/, RECUR: /^RCR#rcr_[0-9A-HJKMNP-TV-Z]{26}$/, DUE: /^(JOB|DLV)#/, OPEN: /^(INV|SINV)#/ } as const;
/** Company items shared by both modes: they carry the shared stamp only. */
const SHARED = /^(META$|MEMBER#|INVITE#)/;
const ONE_MODE = 'An API key, binding or verification is created by a put on an absent key and then changed by updates without a stamp, so it keeps its mode';
/** What a test-mode unit may seed in the live partition while it creates the company (§4.7): the default series. */
const LIVE_SEED = /^(SER|SERCTR)#/;
/** Company items a test-mode unit owns on its own when stamped with its mode: its API keys (`KEY#<key ID>`). */
const OWN_MODE_COMPANY = new RegExp(`^KEY#${OBJECT_ID.source.slice(1)}`);
/** Items that expire (ttl.ts), by zone: webhook deliveries; invitations; idempotency records. */
const EXPIRING: Partial<Record<WriteZone, RegExp>> = { mode: /^(DLV|DREF)#/, company: /^INVITE#/, idempotency: /^/ };
/** The unit writes its own event and audit record: business operations never touch either. */
const OUTBOX = /^(EVT|AUD)#/;
/** The §4.5 items of the company and account partitions (fiscal profiles are their own zone). */
const COMPANY_ITEMS = /^(META$|MEMBER#|INVITE#|VERIF#|BINDING#|KEY#)/;
const ACCOUNT_ITEMS = new RegExp(`^(PROFILE$|${OPERATOR_SK}$|MEMBER#|CMP#|KEY#)`);
/** AP20's operator queue of each company item that has one. */
export const VAT_REVIEW_QUEUE = 'OPSQ#verification';
const OPERATOR_QUEUES: Record<string, string> = { VERIF: VAT_REVIEW_QUEUE, BINDING: 'OPSQ#bindings' };
const KINDS = ['put', 'update', 'delete', 'check'] as const;
/** A private, validated copy of an operation of exactly one kind: what was checked is what commits. */
function single(op: WriteOp): WriteOp {
  if (!op || typeof op !== 'object' || KINDS.filter(kind => Object.hasOwn(op, kind)).length !== 1) throw new InvalidRequestError('An operation has exactly one of put, update, delete and check');
  let copy: WriteOp;
  try { copy = structuredClone(op); } catch { throw new InvalidRequestError('An operation is plain data'); }
  checkOp(copy); // attribute names are strings, sizes and limits hold
  return copy;
}
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
/** The three actors of §4.9, with exactly their fields. */
function validActor(actor: Actor | undefined): actor is Actor {
  if (!actor || typeof actor !== 'object') return false;
  const fields = Object.keys(actor).sort().join();
  if (actor.type === 'user') return fields === 'subject,type' && text(actor.subject);
  if (actor.type === 'api_key') return text(actor.key) && typeof actor.agent === 'boolean' &&
    (fields === 'agent,key,type' || (fields === 'agent,installation,key,type' && !actor.agent && typeof actor.installation === 'string' &&
      INSTALLATION_ID.test(actor.installation) && OBJECT_ID.test(actor.key)));
  if (actor.type === 'system') return fields === 'name,type' && text(actor.name);
  return false;
}
/** True when `condition` is exactly `when.itemAbsent`: the put creates the item. */
const isItemAbsent = (condition: Condition | undefined) => !!condition && condition.op === 'not_exists' && condition.attr === 'pk' && Object.keys(condition).length === 2;
/** The company fields only the owner changes, never with a key (§5.2: live activation, VAT verification, adapter). */
const LIVE_FIELDS = ['live_status', 'vat_verification', 'sandbox_only', 'live_adapter'];
/**
 * Operator flags of an account (§2.1.1 `platform_pilot` and the activation-link cap): in their own `OPERATOR` item,
 * written only by a system actor (the operator path), never by the account's own people or keys; never on `PROFILE`
 * (ADR-0006 seams, PR-25).
 */
const OPERATOR_FIELDS = ['platform_pilot', 'activation_link_cap'];
/** A put on an absent key, or on one expired by `now` (seconds; `absentOrExpired`): never over a live record. */
const putsOnce = (condition: Condition | undefined, now: number) => isItemAbsent(condition) || (condition?.op === 'or' && condition.all.length === 2
  && isItemAbsent(condition.all[0]) && condition.all[1]!.op === 'le' && condition.all[1]!.attr === 'ttl' && typeof condition.all[1]!.value === 'number' && condition.all[1]!.value <= now);
/** Exactly the attributes a record of a creation carries: all of them, and nothing else (no stamp, no index attribute). */
const hasExactly = (item: Item, names: readonly string[]) => Object.keys(item).length === names.length + 2 && names.every(name => Object.hasOwn(item, name) && item[name] !== undefined);
/** The 72-hour TTL of a creation's records (ttl.ts `idempotency`), give or take a minute of clock skew. */
const creationTtl = (ttl: unknown, now: number) => typeof ttl === 'number' && Number.isInteger(ttl) && ttl >= now + 72 * 3600 - 60 && ttl <= now + 72 * 3600 + 60;
const touchesAny = (op: WriteOp, names: readonly string[]) => 'put' in op ? names.some(name => Object.hasOwn(op.put, name))
  : 'update' in op && names.some(name => Object.hasOwn(op.changes.set ?? {}, name) || Object.hasOwn(op.changes.add ?? {}, name) || !!op.changes.remove?.includes(name));
/**
 * §5.2 "never via key": members and invitations (of the company or the account), memberships, provider bindings,
 * VAT verification, live activation, deleting or unlinking the company, closing the account. A key may still create a
 * company.
 */
function neverByKey(zone: WriteZone, key: Key, op: WriteOp, creates: boolean): boolean {
  if (zone === 'mode' && /^(INS|INSREF|WAS)#/.test(key.sk)) return true;
  if (zone === 'company_membership' || zone === 'account_membership') return true;
  // Unlinking a company from its account is deleting it, as far as the account sees.
  if (zone === 'account' && key.sk.startsWith('CMP#') && 'delete' in op) return true;
  if ((zone === 'company' || zone === 'account') && /^(MEMBER|INVITE|BINDING|VERIF)#/.test(key.sk)) return true;
  const root = zone === 'company' ? key.sk === 'META' : zone === 'account' && key.sk === 'PROFILE';
  if (!root || 'check' in op) return false;
  if ('delete' in op) return true;
  if ('put' in op) return !creates;
  return zone === 'company' && LIVE_FIELDS.some(name => name in (op.changes.set ?? {}) || name in (op.changes.add ?? {}) || op.changes.remove?.includes(name));
}
/** A new company starts inactive and unverified, without a live adapter (§4.7, §4.8). */
function startsInactive(item: Item): boolean {
  const verification = stampKeys(item.vat_verification);
  return item.live_status === 'inactive' && verification.state === 'unverified' && verification.method === undefined && verification.verified_at === undefined && item.live_adapter === undefined;
}
const defaultBackoff = (attempt: number) => new Promise<void>(resolve => setTimeout(resolve, attempt * (25 + Math.random() * 75)));

interface Entry { op: WriteOp; label: string; seeds?: boolean; live?: boolean; createsCompany?: boolean; createsSandbox?: boolean; createsAccount?: boolean; guardsAccount?: boolean }

export class UnitOfWork {
  readonly #ops: Entry[] = [];
  /** `failed`: the store answered neither yes nor no, so the unit may have committed and cannot be committed again. */
  #state: 'open' | 'committing' | 'committed' | 'failed' = 'open';
  readonly #kv: KeyValueStore;
  // Private and fixed at construction: a unit's scope, actor and capability never change afterwards.
  readonly #scope: TenantScope;
  readonly #actor: Actor;
  readonly #grant: ReturnType<typeof sessionGrant>;
  #teamDeadline: string | undefined;
  readonly #administer?: Administration;
  readonly #sandbox: boolean;
  readonly #clock: () => number;
  readonly #newId: (prefix: string, now: number) => string;
  readonly #backoff: (attempt: number) => Promise<void>;

  constructor(kv: KeyValueStore, scope: TenantScope, actor: Actor, options: UnitOfWorkOptions = {}) {
    assertIssued(scope);
    let copy: Actor | undefined;
    try { copy = structuredClone(actor); } catch { copy = undefined; }
    if (!validActor(copy)) throw new TypeError('An actor is a user (subject), an API key (key, agent) or a system process (name)');
    if (options.administer !== undefined && options.administer !== 'company' && options.administer !== 'account') throw new TypeError('Unknown capability');
    if (options.sandbox !== undefined && (options.sandbox !== true || scope.mode !== 'test')) throw new TypeError('Only a test-mode unit acts for a sandbox');
    this.#kv = kv;
    this.#scope = scope;
    this.#actor = Object.freeze(copy);
    this.#grant = sessionGrant(actor, scope);
    this.#administer = options.administer;
    this.#sandbox = options.sandbox === true;
    this.#clock = options.clock ?? Date.now;
    this.#newId = options.newId ?? ((prefix, now) => `${prefix}_${monotonicUlid(now)}`);
    this.#backoff = options.backoff ?? defaultBackoff;
    Object.freeze(this);
  }

  get scope(): TenantScope { return this.#scope; }
  get actor(): Actor { return this.#actor; }

  #closed() {
    return new Error({ open: '', committing: 'This unit of work is committing', committed: 'This unit of work is already committed', failed: 'This unit of work failed with an unknown outcome' }[this.#state]);
  }

  /** Adds operations all or none: each is scoped and checked now, with its label, rather than at commit. */
  #add(ops: readonly WriteOp[], label?: string) {
    if (this.#state !== 'open') throw this.#closed();
    if (this.#ops.length + ops.length > MAX_BUSINESS_OPERATIONS) throw new InvalidRequestError(`${label ?? 'operation'}: a unit of work holds at most ${MAX_BUSINESS_OPERATIONS} business operations`);
    const entries = ops.map((op, index) => {
      const name = label ?? `operation ${this.#ops.length + index}`;
      try {
        const entry = this.#scoped(single(op));
        checkOp(entry.op);
        return { ...entry, label: name };
      } catch (error) {
        if (error instanceof InvalidKeyError || error instanceof InvalidRequestError) { error.message = `${name}: ${error.message}`; throw error; }
        throw new InvalidRequestError(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    });
    this.#ops.push(...entries);
    return this;
  }

  /**
   * The rule of a zone for this unit: the capability it needs, whether it is outside what a test-mode unit owns, and
   * the stamps its items carry.
   */
  #rule(zone: WriteZone, key: Key): { needs?: Administration; outside: boolean; stamps: TenantStamp[] } {
    const { account, company, mode } = this.#scope;
    const other = mode === 'test' ? 'live' : 'test';
    const test = mode === 'test';
    switch (zone) {
      case 'mode': return { outside: false, stamps: [stampOf(this.#scope)] };
      case 'other_mode': return { needs: 'account', outside: test, stamps: [{ account, company, mode: other }] };
      case 'profile': {
        // §5.2: the live profile is the owner's and admins'; from a live unit, the test copy too (reset_from_live).
        if (key.sk === keys.profile(this.#scope).sk) return { needs: test ? undefined : 'company', outside: false, stamps: [stampOf(this.#scope)] };
        return { needs: test ? 'account' : 'company', outside: test, stamps: [{ account, company, mode: other }] };
      }
      case 'company': return { needs: 'company', outside: test && !this.#sandbox, stamps: [SHARED.test(key.sk) ? sharedStamp(this.#scope) : stampOf(this.#scope)] };
      case 'account': return { needs: 'account', outside: test, stamps: [{ account }] };
      case 'company_membership': return { needs: 'company', outside: test && !this.#sandbox, stamps: [] };
      case 'account_membership': return { needs: 'account', outside: test, stamps: [] };
      default: return { outside: false, stamps: [] };
    }
  }

  /**
   * Index attributes only where they cannot reach another scope's lists or queues (§4.5). GSI1 (ADR-0006 seams, PR-28):
   * an item is in a list with both attributes or in none, so an operation sets both or removes both (never `add`); only
   * a listed object (`<TYPE>#<id>` of a GSI1 list type) carries them, in its own mode partition's list of that type,
   * and its sort key ends with its ID.
   */
  #checkIndexAttributes(zone: WriteZone, key: Key, op: WriteOp) {
    const values: Readonly<Record<string, unknown>> = 'put' in op ? op.put : 'update' in op ? op.changes.set ?? {} : {};
    const pk = values.gsi1pk, sk1 = values.gsi1sk, queue = values.gsi2pk, sk2 = values.gsi2sk;
    const listed = zone === 'mode' || zone === 'other_mode';
    // An item is in a list (GSI1) or a queue (GSI2) with both of the index's attributes or in none (PR-28, PR-35).
    const together = (a: string, b: string) => (values[a] === undefined) === (values[b] === undefined) && (!('update' in op) || (!Object.hasOwn(op.changes.add ?? {}, a) && !Object.hasOwn(op.changes.add ?? {}, b)
      && !!op.changes.remove?.includes(a) === !!op.changes.remove?.includes(b)));
    if (!together('gsi1pk', 'gsi1sk')) throw new InvalidKeyError('gsi1pk and gsi1sk are set together or removed together');
    if (!together('gsi2pk', 'gsi2sk')) throw new InvalidKeyError('gsi2pk and gsi2sk are set together or removed together');
    if (pk !== undefined) {
      const [type = '', objectId = ''] = key.sk.split('#');
      const object = (LIST_TYPES as readonly string[]).includes(type) && key.sk === `${type}#${objectId}` && OBJECT_ID.test(objectId);
      if (!(listed && object && pk === `${key.pk}#${type}`)) throw new InvalidKeyError('gsi1pk names a list of the item\'s own mode partition');
      if (typeof sk1 !== 'string' || !sk1.endsWith(`#${objectId}`)) throw new InvalidKeyError('gsi1sk ends with the object ID');
    }
    const operator = zone === 'company' && this.#scope.mode === 'live' ? OPERATOR_QUEUES[key.sk.split('#')[0]!] : undefined;
    // The scheduler re-enqueues what `DUE#` holds and alarms on what `OPEN#` holds (PR-35): jobs and deliveries are
    // due, invoices are open, nothing else enters either queue.
    const work = typeof queue === 'string' ? WORK_QUEUE.exec(queue)?.[1] : undefined;
    const queued = typeof queue === 'string' && (listed ? work !== undefined && WORK_ITEMS[work as keyof typeof WORK_ITEMS].test(key.sk) : queue === operator);
    if (queue !== undefined && !queued) throw new InvalidKeyError('gsi2pk names a work queue (DUE# for jobs and deliveries, OPEN# for invoices, RECUR# for recurring invoices, WHALERT# for owner alerts) or, from a live unit, the operator queue of verifications and bindings');
    if (sk2 !== undefined && !((listed || zone === 'company') && typeof sk2 === 'string' && sk2.endsWith(`#${key.pk}#${key.sk}`))) throw new InvalidKeyError('gsi2sk ends with the item\'s own key');
  }

  /**
   * A check needs no capability, and reads only items the scope reads whatever their stamp: its mode partition, its
   * own profile, the company's shared items (META, members, invitations) and the account item.
   */
  #checked(op: WriteOp & { check: Key }, zone: WriteZone, key: Key): Omit<Entry, 'label'> {
    // A verified, inactive company has already claimed this VAT number. Activation may confirm
    // only its own claim, in the same transaction. No other tenant's claim is observable.
    if (zone === 'guard' && key.pk.startsWith('VATCLAIM#') && this.#scope.mode === 'live' && this.#actor.type === 'system'
      && this.#actor.name === 'sdicoop-verification' && this.#administer === 'company') {
      return { op: { ...op, when: when.and(when.eq('company', this.#scope.company), when.eq('owner', this.#scope.company), op.when!) } };
    }
    // The original operator path must never race or sidestep a document review.
    if (zone === 'company' && sameKey(key, keys.verification(this.#scope, this.#scope.company))
      && this.#scope.mode === 'live' && this.#actor.type === 'system' && this.#actor.name === 'sdicoop-verification'
      && this.#administer === 'company' && isItemAbsent(op.when)) return { op };
    const readable = zone === 'mode' || (zone === 'profile' && key.sk === keys.profile(this.#scope).sk) || (zone === 'company' && SHARED.test(key.sk)) || (zone === 'account' && key.sk === 'PROFILE');
    if (!readable) throw new InvalidKeyError('A check reads only what the scope may read');
    return { op: sameKey(key, keys.company(this.#scope)) ? { ...op, when: when.and(this.#owned(), op.when!) } : op };
  }

  /**
   * The condition every operation on the company item, and the commit, puts on it: its account; for a sandbox unit,
   * that it is a sandbox; for a live unit, that it is not (a sandbox never goes live, UX-02).
   */
  #owned(): Condition {
    const account = when.eq('account', this.#scope.account);
    if (this.#sandbox) return when.and(account, when.eq('sandbox_only', true));
    return this.#scope.mode === 'live' ? when.and(account, when.ne('sandbox_only', true)) : account;
  }

  /** Applies the rules of the operation's zone (see the module comment), or throws. */
  #scoped(op: WriteOp): Omit<Entry, 'label'> {
    const key = opKey(op);
    const zone = writeZone(this.#scope, key);
    if ('check' in op) return this.#checked(op, zone, key);
    if (zone === 'creation_idempotency') throw new InvalidKeyError('The idempotency record of a creation is the commit\'s, never a business operation');
    if (zone === 'account_creation') return this.#accountGuard(op);
    const { needs, outside, stamps } = this.#rule(zone, key);
    // The company and account partitions hold only their §4.5 items: never router prefixes (EVT#, AUD#, JOB#, …).
    if ((zone === 'company' && !COMPANY_ITEMS.test(key.sk)) || (zone === 'account' && !ACCOUNT_ITEMS.test(key.sk))) throw new InvalidKeyError('Only the §4.5 items of the company and account partitions are written there');
    if ((zone === 'mode' || zone === 'other_mode') && OUTBOX.test(key.sk)) throw new InvalidKeyError('Business operations never write EVT# or AUD# items: the unit writes its own (§4.4)');
    const changes = 'update' in op ? op.changes : undefined;
    const expires = 'put' in op ? Object.hasOwn(op.put, 'ttl') : !!changes && (Object.hasOwn(changes.set ?? {}, 'ttl') || Object.hasOwn(changes.add ?? {}, 'ttl') || !!changes.remove?.includes('ttl'));
    if (expires && !EXPIRING[zone]?.test(key.sk)) throw new InvalidKeyError('Only webhook deliveries, invitations and idempotency records carry a ttl; the unit sets the event\'s (ttl.ts)');
    if (needs && this.#administer !== needs && this.#administer !== 'account') throw new InvalidKeyError(`Writing this item needs the ${needs} administration capability`);
    const creates = 'put' in op && isItemAbsent(op.when);
    let seeds = false;
    if (outside) {
      // A test-mode unit never changes what live reads. It creates a company (§4.7), which seeds both modes: those
      // creations commit only with the company's own (`createsCompany`, checked at commit). Its own API keys, stamped
      // with its mode, need no company creation.
      if (!creates) throw new InvalidKeyError('A test-mode unit never changes what live reads: here it only creates absent items, with the company (§4.7)');
      if (zone === 'other_mode' && !LIVE_SEED.test(key.sk)) throw new InvalidKeyError('A test-mode unit seeds only the default series in live (§4.7)');
      seeds = !(zone === 'company' && 'put' in op && OWN_MODE_COMPANY.test(key.sk) && sameStamp(op.put.tenant, stampOf(this.#scope)));
    }
    // What a test unit writes in live: never with a developer sandbox, which has no live partition (checked at commit).
    const live = this.#scope.mode === 'test' && (zone === 'other_mode' || (zone === 'profile' && key.sk !== keys.profile(this.#scope).sk));
    if (this.#actor.type === 'api_key' && neverByKey(zone, key, op, creates)) throw new InvalidKeyError('§5.2: members, invitations, memberships, provider bindings, VAT verification, live activation and deletions are never done with an API key');
    const written: Readonly<Record<string, unknown>> = 'put' in op ? op.put : 'update' in op ? op.changes.set ?? {} : {};
    const and = (condition: Condition, user?: Condition) => user ? when.and(condition, user) : condition;
    if (!stamps.length) {
      // Unstamped zones: nothing a tenant read or list could pick up.
      if (Object.keys(written).some(name => name === 'tenant' || INDEX_ATTRIBUTES.has(name))) throw new InvalidKeyError('Items outside the tenant partitions carry no tenant stamp and no index attribute');
      if (zone === 'company_membership' || zone === 'account_membership') {
        if ('put' in op && (op.put.account !== this.#scope.account || (zone === 'company_membership' ? op.put.company !== this.#scope.company : Object.hasOwn(op.put, 'company')))) throw new InvalidKeyError('A membership names the scope\'s account and company');
        if (!('update' in op)) return { op, seeds };
        const { set, add, remove } = op.changes;
        if (['account', 'company'].some(name => name in (set ?? {}) || name in (add ?? {}) || remove?.includes(name))) throw new InvalidKeyError('A membership keeps its account and company');
        // A membership is born by a put that names them.
        return { op: { ...op, when: and(when.itemPresent, op.when) }, seeds };
      }
      if (zone !== 'guard') return { op };
      // Global guards (live mode): FNAME# is claimed for ever by its company; VATCLAIM# is claimed and released only
      // by the verification worker, for a company, with the company capability (§5.1, SEC-01).
      const vat = key.pk.startsWith('VATCLAIM#');
      if (this.#scope.mode !== 'live') throw new InvalidKeyError('Global guards belong to live mode');
      if (vat && this.#actor.type !== 'system') throw new InvalidKeyError('VATCLAIM# is written only by a system actor, the verification worker (§5.1)');
      if (vat && this.#administer !== 'company' && this.#administer !== 'account') throw new InvalidKeyError('Writing this item needs the company administration capability');
      if ('put' in op && creates && op.put.company === this.#scope.company && (!vat || op.put.owner === this.#scope.company)) return { op };
      if ('delete' in op && vat) return { op: { ...op, when: and(when.eq('company', this.#scope.company), op.when) } };
      throw new InvalidKeyError('A global guard is only claimed (put on an absent key) by its company; only VATCLAIM# is ever released');
    }
    this.#checkIndexAttributes(zone, key, op);
    const company = sameKey(key, keys.company(this.#scope));
    if (zone === 'account' && key.sk === OPERATOR_SK && this.#actor.type !== 'system') throw new InvalidKeyError('An account\'s operator flags (platform_pilot) are set by the operator only (§2.1.1)');
    if (sameKey(key, keys.account(this.#scope)) && touchesAny(op, OPERATOR_FIELDS)) throw new InvalidKeyError('An account\'s operator flags live in its OPERATOR item, never in its PROFILE');
    // A developer sandbox never goes live (UX-02) and a company never becomes one: `sandbox_only` is set at creation
    // only, always as a boolean; the company item is deleted only by the operator's offboarding (a system actor).
    if (company && 'update' in op && touchesAny(op, ['sandbox_only'])) throw new InvalidKeyError('sandbox_only is set when the company is created, never changed');
    if (company && 'delete' in op && this.#actor.type !== 'system') throw new InvalidKeyError('The company item is deleted only by the offboarding path (a system actor)');
    // A sandbox is created by its test unit (no live partition); an API key in test creates nothing else (PR-25).
    if (company && 'put' in op && creates && op.put.sandbox_only === true && this.#scope.mode !== 'test') throw new InvalidKeyError('A developer sandbox is created by a test-mode unit: it has no live partition');
    if (company && 'put' in op && creates && op.put.sandbox_only !== true && this.#scope.mode === 'test' && this.#actor.type === 'api_key') throw new InvalidKeyError('A test API key creates only developer sandboxes');
    const owned = () => this.#owned();
    // Keys, bindings and verifications name no mode: their stamp does, so a put only creates them and an update never
    // restamps them (a live unit may still revoke a test key, which stays a test key).
    const oneMode = zone === 'company' && !SHARED.test(key.sk);
    // The company and the account items name themselves: `id` is the key's, never another one.
    const rootId = company ? this.#scope.company : sameKey(key, keys.account(this.#scope)) ? this.#scope.account : undefined;
    if ('put' in op) {
      const tenant = op.put.tenant;
      if (!stamps.some(stamp => sameStamp(tenant, stamp))) throw new InvalidKeyError('An item written in the scope\'s partitions carries exactly the stamp of its zone');
      if (company && typeof op.put.sandbox_only !== 'boolean') throw new InvalidKeyError('A company item says whether it is a sandbox (sandbox_only)');
      if (company && op.put.account !== this.#scope.account) throw new InvalidKeyError('A company belongs to the scope\'s account');
      if (rootId && op.put.id !== rootId) throw new InvalidKeyError('The company and account items carry their own ID');
      if (company && creates && !startsInactive(op.put)) throw new InvalidKeyError('A company starts inactive and unverified, without a live adapter (§4.7)');
      if (oneMode && !creates) throw new InvalidKeyError(ONE_MODE);
      // The company item is created (on an absent key, inactive), or rewritten by its own account, keeping its
      // `sandbox_only`: never taken over.
      if (company) return { op: creates ? op : { ...op, when: and(when.and(owned(), when.eq('sandbox_only', op.put.sandbox_only === true)), op.when) }, seeds, createsCompany: creates, ...(creates && op.put.sandbox_only === true ? { createsSandbox: true } : {}) };
      // The account item is created on an absent key, or rewritten in place: a plain put never re-creates it.
      return { op: rootId && !creates ? { ...op, when: and(when.itemPresent, op.when) } : op, seeds, ...(live ? { live } : {}), ...(rootId && creates ? { createsAccount: true } : {}) };
    }
    if ('update' in op) {
      const { set = {}, add = {}, remove = [] } = op.changes;
      const touches = (name: string) => Object.hasOwn(set, name) || Object.hasOwn(add, name) || remove.includes(name);
      const stamp = set.tenant;
      if (stamp !== undefined && !stamps.some(allowed => sameStamp(stamp, allowed))) throw new InvalidKeyError('An update sets only the stamp of its zone');
      if (oneMode && stamp !== undefined) throw new InvalidKeyError(ONE_MODE);
      if (rootId && touches('id')) throw new InvalidKeyError('The company and account items carry their own ID');
      if (remove.includes('tenant') || Object.hasOwn(add, 'tenant') || (company && touches('account'))) throw new InvalidKeyError('An update keeps the tenant stamp and the company\'s account');
      // Without a stamp an update could create an unowned item, and the root items are born only by a checked put:
      // such updates apply to an existing item only.
      op = stamp === undefined || rootId ? { ...op, when: and(when.itemPresent, op.when) } : op;
    }
    return { op: company ? { ...op, when: and(owned(), op.when) } as WriteOp : op, ...(live ? { live } : {}) };
  }

  /**
   * The idempotency record of a request that creates the company (`POST /v1/companies`, PR-25): only in the unit that
   * creates it, put once (on an absent or expired key), the record of the acting user or, for a key, of the scope's
   * account; never stamped or indexed, since no tenant reads it.
   */
  #creationRecord(op: WriteOp): WriteOp {
    const key = opKey(op);
    if (!this.#ops.some(entry => entry.createsCompany)) throw new InvalidKeyError('A creation\'s idempotency record commits only with the company it creates');
    const own = this.#actor.type === 'user' ? key.pk.startsWith(`IDEMP#USER#${this.#actor.subject}#`) : key.pk.startsWith(`IDEMP#ACC#${this.#scope.account}#${this.#scope.mode}#`);
    if (!own) throw new InvalidKeyError('A creation\'s idempotency record is the acting user\'s, or for a key the account\'s in the unit\'s mode');
    const now = Math.floor(this.#clock() / 1000);
    if (!('put' in op) || !putsOnce(op.when, now)) throw new InvalidKeyError('A creation\'s idempotency record is put once (on an absent or expired key), without a tenant stamp or index attributes');
    // Exactly the record of this creation: its company, a 72-hour TTL, nothing else.
    const { put } = op;
    if (!hasExactly(put, ['state', 'status', 'resource_id', 'fingerprint', 'created', 'ttl']) || put.resource_id !== this.#scope.company || !creationTtl(put.ttl, now)) throw new InvalidKeyError('A creation\'s idempotency record names the company it creates, with the idempotency TTL and no other attribute');
    return op;
  }

  /**
   * The guard under which a user's first own account is created (`USER#<sub>`/`OWNED_ACCOUNT`, PR-25): two concurrent
   * first creations would otherwise each create an account. Only the acting user's, naming the unit's account, with
   * the idempotency TTL and nothing else; put once (on an absent or expired key), or over the user's stale guard of
   * another account (`or(absent, expired, account = <old>)`: the handler takes it over once the user no longer owns that
   * account). It commits only with the account and the company it creates (checked at commit).
   */
  #accountGuard(op: WriteOp): Omit<Entry, 'label'> {
    if (this.#actor.type !== 'user' || opKey(op).pk !== keys.membership(this.#actor.subject, this.#scope).pk) throw new InvalidKeyError('The account-creation guard is the acting user\'s');
    const now = Math.floor(this.#clock() / 1000);
    const condition = 'put' in op ? op.when : undefined;
    const takeover = condition?.op === 'or' && condition.all.length === 3 && putsOnce({ op: 'or', all: condition.all.slice(0, 2) }, now)
      && condition.all[2]!.op === 'eq' && condition.all[2]!.attr === 'account' && condition.all[2]!.value !== this.#scope.account;
    if (!('put' in op) || !(putsOnce(condition, now) || takeover)) throw new InvalidKeyError('The account-creation guard is put once (on an absent or expired key), without a tenant stamp or index attributes');
    if (!hasExactly(op.put, ['account', 'created', 'ttl']) || op.put.account !== this.#scope.account || !creationTtl(op.put.ttl, now)) throw new InvalidKeyError('The account-creation guard names the unit\'s account, with the idempotency TTL and no other attribute');
    return { op, guardsAccount: true };
  }

  put(item: Item, options: { when?: Condition; label?: string } = {}) { return this.#add([{ put: item, when: options.when }], options.label); }
  update(key: Key, changes: Changes, options: { when?: Condition; label?: string } = {}) { return this.#add([{ update: key, changes, when: options.when }], options.label); }
  delete(key: Key, options: { when?: Condition; label?: string } = {}) { return this.#add([{ delete: key, when: options.when }], options.label); }
  check(key: Key, condition: Condition, label?: string) { return this.#add([{ check: key, when: condition }], label); }
  /** Guards, index moves and other prepared operations (guards.ts), added all or none. */
  include(ops: WriteOp | readonly WriteOp[], label?: string) { return this.#add([ops].flat(), label); }

  /** A closed command vocabulary for operations that also own a mailbox or other global index.
   * Keep arbitrary writes on the normal zone-checked path. The command supplies its own event and audit.
   */
  commitTeam(command: TeamCommand) {
    if (this.#state !== 'open') throw this.#closed();
    if (this.#ops.length || this.#administer !== 'company' || (this.#scope.mode === 'test') !== this.#sandbox) {
      throw new InvalidKeyError('Team changes take their own company unit in the home mode');
    }
    const mutation = teamMutation(this.#scope, this.#actor, structuredClone(command), this.#clock());
    this.#teamDeadline = command.kind === 'change' ? command.grant?.access_expires_at : command.invitation.expires_at;
    return this.#commitAccess(mutation);
  }

  commitCredential(command: CredentialCommand) {
    if (this.#state !== 'open') throw this.#closed();
    if (this.#ops.length || this.#administer !== (command.record.company ? 'company' : 'account') || (this.#scope.mode === 'test') !== this.#sandbox) {
      throw new InvalidKeyError('Key changes take their own administration unit in the home mode');
    }
    return this.#commitAccess(credentialMutation(this.#scope, this.#actor, structuredClone(command), this.#clock()));
  }

  #commitAccess({ entries, event, audit }: AccessMutation) {
    for (const entry of entries) checkOp(entry.op);
    this.#ops.push(...entries);
    return this.commit({ event, audit });
  }

  /**
   * Commits the business operations with their events, the audit record and the optional idempotency record. On a
   * failed condition nothing is written and `UnitOfWorkConflict` names the failed operations (`company` when the
   * company does not exist or belongs to another account). A conflict with a concurrent transaction is retried twice:
   * nothing was written, and every condition is evaluated again. On any other error the outcome is unknown (the
   * transaction may still commit), so the unit stays closed: the caller reads the state back instead.
   *
   * `event` is one event or, for a change that passes several states at once (a send: `invoice.submitting` and
   * `invoice.queued`; a submit answered at once: `invoice.submitted` and `invoice.delivered`), up to four, in order:
   * their IDs sort in that order. A unit whose only operations create `JOB#` items (a job request, PR-35: the job's
   * worker commits the business change with its events) may commit without one.
   */
  commit(request: { event: EventInput | readonly EventInput[]; audit: AuditInput; idempotency?: WriteOp }): Promise<{ event: string; events: string[]; audit: string }>;
  commit(request: { event?: undefined; audit: AuditInput; idempotency?: WriteOp }): Promise<{ events: string[]; audit: string }>;
  async commit(request: { event?: EventInput | readonly EventInput[]; audit: AuditInput; idempotency?: WriteOp }): Promise<{ event?: string; events: string[]; audit: string }> {
    if (this.#state !== 'open') throw this.#closed();
    // Measured and written from one private copy.
    let input: { events: EventInput[]; audit: AuditInput; idempotency?: WriteOp };
    try { input = { events: request.event === undefined ? [] : structuredClone([request.event].flat()) as EventInput[], audit: structuredClone(request.audit), idempotency: request.idempotency }; } catch { throw new InvalidRequestError('An event and an audit record are plain data'); }
    const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
    if (input.events.some(event => !record(event) || !text(event.type) || !record(event.object)) || !record(input.audit) || !text(input.audit.action) || !text(input.audit.target)
      || (input.audit.details !== undefined && !record(input.audit.details))) throw new InvalidRequestError('An event has a type and an object, an audit record an action and a target');
    if (!this.#ops.length) throw new InvalidRequestError('A unit of work commits at least one business operation');
    if (input.events.length > MAX_EVENTS) throw new InvalidRequestError(`A unit of work commits at most ${MAX_EVENTS} events`);
    // A job request changes nothing observable: only puts of new JOB# items, whose worker commits the change and its events.
    const jobRequest = this.#ops.every(({ op }) => 'put' in op && isItemAbsent(op.when) && JOB.test(op.put.sk));
    if (!input.events.length && !jobRequest) throw new InvalidRequestError('A unit of work commits its business change with an event; only a job request (new JOB# items alone) commits none');
    if (this.#ops.some(entry => entry.seeds) && !this.#ops.some(entry => entry.createsCompany)) throw new InvalidKeyError('A test-mode unit writes what live reads only while it creates the company (§4.7)');
    if (this.#ops.some(entry => entry.guardsAccount) && !(this.#ops.some(entry => entry.createsAccount) && this.#ops.some(entry => entry.createsCompany))) throw new InvalidKeyError('The account-creation guard commits only with the account and the company it creates');
    if (this.#ops.some(entry => entry.createsSandbox) && this.#ops.some(entry => entry.live)) throw new InvalidKeyError('A developer sandbox has no live partition: its creation writes nothing live reads');
    // Webhook payloads are snapshot-lite, under 20 KB (§2.2 "Webhooks"): never the lines of a document.
    for (const event of input.events) {
      let size: number;
      try { size = Buffer.byteLength(JSON.stringify(event.object)); } catch { throw new InvalidRequestError('An event object is plain data'); }
      if (size > MAX_EVENT_OBJECT_BYTES) throw new InvalidRequestError(`An event object is at most ${MAX_EVENT_OBJECT_BYTES} bytes`);
      if (!isEventType(event.type)) throw new InvalidRequestError(`Unknown event type ${JSON.stringify(String(event.type).slice(0, 60))}: the §4.4 catalogue is in events/types.ts`);
    }
    let auditSize: number;
    try { auditSize = Buffer.byteLength(JSON.stringify({ action: input.audit.action, target: input.audit.target, details: input.audit.details })); } catch { throw new InvalidRequestError('Audit details are plain data'); }
    if (auditSize > MAX_AUDIT_BYTES) throw new InvalidRequestError(`An audit record's action, target and details are at most ${MAX_AUDIT_BYTES} bytes`);
    let idempotency: WriteOp | undefined;
    if (input.idempotency) {
      const op = single(input.idempotency);
      const zone = 'check' in op ? undefined : writeZone(this.#scope, opKey(op));
      if (zone === 'idempotency') idempotency = this.#scoped(op).op;
      else if (zone === 'creation_idempotency') idempotency = this.#creationRecord(op);
      else throw new InvalidKeyError('The idempotency operation writes the scope\'s IDEMP# record');
    }
    const now = this.#clock();
    const created = new Date(now).toISOString();
    const tenant = stampOf(this.#scope);
    // IDs of the commit's own millisecond, sorted and given in order, so the events of one commit list in the order
    // they happened, and never after the next commit's (a forward-dated ID would).
    const ids = input.events.map(() => this.#newId('evt', now)).sort();
    const events = input.events.map((event, index) => ({ event, id: ids[index]! }));
    const audit = this.#newId('aud', now);
    const auditKey = keys.entity(this.#scope, 'AUD', audit);
    const company = keys.company(this.#scope);
    const touchesCompany = this.#ops.some(({ op }) => sameKey(opKey(op), company));
    const eventOp = ({ event, id }: { event: EventInput; id: string }) => {
      const eventKey = keys.entity(this.#scope, 'EVT', id);
      return { label: 'event', op: { put: { ...eventKey, tenant, object: 'event', id, type: event.type, livemode: this.#scope.mode === 'live', created, actor: this.#actor, data: { object: event.object }, ...undispatched(eventKey, created), ...ttlFor('event', now) }, when: when.itemAbsent } };
    };
    // An authenticated app may have been disconnected between reading a document and committing the mutation.
    // The independently running SdI worker is a system actor and must still process outcomes after disconnect.
    const caller = this.#actor;
    const appChecks = caller.type === 'api_key' && caller.installation ? [
      { label: 'installation', op: { check: keys.entity(this.#scope, 'INS', caller.installation),
        when: grantCondition(this.#scope, caller.installation, created) } },
      { label: 'installation_key', op: { check: keys.companyKey(this.#scope, caller.key),
        when: when.and(when.eq('installation', caller.installation), when.eq('id', caller.key), when.eq('mode', this.#scope.mode),
          when.eq('company', this.#scope.company), when.eq('account', this.#scope.account), when.notExists('revoked_at'),
          when.or(when.notExists('expires_at'), when.gt('expires_at', created))) } },
    ] : [];
    const all = [
      ...appChecks,
      ...this.#ops.map(({ op, label }) => ({ op, label })),
      // Both wait in the UNDISP# queue until the stream router (or the sweep) has dispatched them (§4.4, ADR-0028).
      ...events.map(eventOp),
      { label: 'audit', op: { put: { ...auditKey, tenant, id: audit, action: input.audit.action, target: input.audit.target, actor: this.#actor, at: created, ...(input.audit.details ? { details: input.audit.details } : {}), ...undispatched(auditKey, created) }, when: when.itemAbsent } },
      ...(idempotency ? [{ label: 'idempotency', op: idempotency }] : []),
      // The company must exist and belong to the scope's account at commit time. An operation on the company item
      // itself carries that condition instead (scoped), and a put of it is checked by its stamp.
      ...(touchesCompany ? [] : [{ label: 'company', op: { check: company, when: this.#owned() } }]),
    ];
    if (this.#grant) guardSessionMutation(this.#grant, this.#scope, all);
    if (all.length > MAX_TRANSACTION_ITEMS) throw new InvalidRequestError(`A unit of work commits at most ${MAX_TRANSACTION_ITEMS} items, its events and audit record included`);
    // Everything above may still throw with nothing sent; from here on the unit is committing.
    this.#state = 'committing';
    for (let attempt = 1; ; attempt++) {
      try {
        // A conflict can delay a retry past a grant or invitation deadline.
        if (this.#grant?.access_expires_at && this.#clock() >= Date.parse(this.#grant.access_expires_at)) throw new SessionGrantChanged();
        if (this.#teamDeadline && this.#clock() >= Date.parse(this.#teamDeadline)) throw new UnitOfWorkConflict(['expired']);
        await this.#kv.transact(all.map(entry => entry.op));
        this.#state = 'committed';
        return { ...(events[0] ? { event: events[0].id } : {}), events: events.map(entry => entry.id), audit };
      } catch (error) {
        if (error instanceof TransactionConflictError && attempt < ATTEMPTS) {
          // Nothing was written: a failing wait leaves the unit open.
          try { await this.#backoff(attempt); } catch (wait) { this.#state = 'open'; throw wait; }
          continue;
        }
        // Nothing was written on these three; anything else (a timeout, TransactionInProgress) may have committed.
        const refused = error instanceof UnitOfWorkConflict || error instanceof SessionGrantChanged || error instanceof ConditionFailedError || error instanceof InvalidRequestError || error instanceof TransactionConflictError;
        this.#state = refused ? 'open' : 'failed';
        if (error instanceof ConditionFailedError) {
          const failed = error.failed.map(index => all[index]?.label ?? `operation ${index}`);
          if (failed.includes('session-grant')) throw new SessionGrantChanged();
          throw new UnitOfWorkConflict(failed);
        }
        throw error;
      }
    }
  }
}
