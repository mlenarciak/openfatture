import { randomUUID } from 'node:crypto';
import { ConditionFailedError, when, type Key, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { z } from 'zod';
import { keys } from './keys.js';
import { assertIssued, type TenantScope } from './scope.js';
import { absentOrExpired, ttlFor } from './ttl.js';

// Only a digest of the request and a reference to the result are persisted. A send-only
// credential can replay its own acknowledgement without obtaining invoice read access.
const base = { fingerprint: z.string().regex(/^[a-f0-9]{64}$/), ttl: z.int().positive() };
const locked = { ...base, fence: z.uuid(), lease_until: z.int().nonnegative() };
const resource = { resource_id: z.string().regex(/^inv_[0-9A-HJKMNP-TV-Z]{26}$/), version: z.int().positive() };
const numbered = z.object({ ...locked, ...resource, state: z.literal('numbered') });
const result = z.discriminatedUnion('status', [
  z.object({ ...resource, status: z.literal(201) }),
  z.object({ ...resource, status: z.literal(200), attempt: z.int().positive().optional(), invoice_status: z.string().optional(), issued: z.boolean().optional() }),
]);
export type StoredResult = z.output<typeof result>;
const row = z.discriminatedUnion('state', [
  z.object({ ...locked, state: z.literal('running') }),
  numbered,
  z.object({ ...base, state: z.literal('done'), result }),
]);
type Lock = Exclude<z.output<typeof row>, { state: 'done' }>;
const LEASE_MS = 60_000;
const owner = (fence: string) => when.eq('fence', fence);

/** A request may only change the state it acquired. A late worker cannot take a number or
 * enqueue a job after another request has taken over. Both transitions join the business write. */
export class RequestLease {
  constructor(private readonly kv: KeyValueStore, private readonly key: Key, private readonly lock: Lock) {}

  get checkpoint() {
    return this.lock.state === 'numbered' ? this.lock : undefined;
  }

  numbered(id: string, version: number, now: number): WriteOp {
    return {
      put: { ...this.key, ...this.lock, state: 'numbered', resource_id: id, version, ...ttlFor('idempotency', now) },
      when: when.and(owner(this.lock.fence), when.eq('state', 'running'), when.gt('lease_until', now)),
    };
  }

  finish(value: StoredResult, now: number, numberedVersion?: number): WriteOp {
    const expected = numberedVersion === undefined ? when.eq('state', 'running') :
      when.and(when.eq('state', 'numbered'), when.eq('version', numberedVersion), when.eq('resource_id', value.resource_id));
    return {
      put: { ...this.key, fingerprint: this.lock.fingerprint, state: 'done', result: result.parse(value), ...ttlFor('idempotency', now) },
      when: when.and(owner(this.lock.fence), expected, when.gt('lease_until', now)),
    };
  }

  /** Failed validation frees the key. If a number was committed, keep that checkpoint even
   * after a lost transaction response. A committed result has no fence and cannot be removed. */
  async release() {
    try {
      await this.kv.delete(this.key, when.and(owner(this.lock.fence), when.eq('state', 'running')));
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
      try {
        await this.kv.update(this.key, { set: { lease_until: 0 } }, when.and(owner(this.lock.fence), when.eq('state', 'numbered')));
      } catch (error) {
        if (!(error instanceof ConditionFailedError)) throw error;
      }
    }
  }
}

export class RequestLeases {
  constructor(private readonly kv: KeyValueStore) {}

  async acquire(scope: TenantScope, path: string, keyDigest: string, fingerprint: string, now: number) {
    assertIssued(scope);
    const key = keys.idempotency(scope, 'POST', path, keyDigest);
    for (let retry = 0; retry < 3; retry++) {
      const current = await this.kv.get(key);
      const old = current && row.parse(current);
      if (old && old.fingerprint !== fingerprint) return { state: 'different' } as const;
      if (old?.state === 'done') return old;
      if (old && old.lease_until > now) break;
      const lock: Lock = { ...(old ?? { state: 'running' as const, fingerprint }),
        ...ttlFor('idempotency', now), fence: randomUUID(), lease_until: now + LEASE_MS };
      // A stale read after numbering must never replace a checkpoint with an empty lock.
      const unchanged = old ? when.and(owner(old.fence), when.eq('state', old.state), when.le('lease_until', now)) : absentOrExpired(now);
      try {
        await this.kv.put({ ...key, ...lock }, unchanged);
        return { state: 'locked', lease: new RequestLease(this.kv, key, lock) } as const;
      } catch (error) {
        if (!(error instanceof ConditionFailedError)) throw error;
      }
    }
    return { state: 'busy' } as const;
  }
}
