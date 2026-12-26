import { randomUUID } from 'node:crypto';
import { ConditionFailedError, TransactionConflictError, when, type Key, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { Repository, keys, partition, gsi2, shardOf, stampOf, UnitOfWorkConflict, type TenantScope } from './index.js';
import { outboxItem } from './outbox.js';
import { activeSubscriber } from './webhook-grants.js';
import { deliveryRecord, endpoint, project, type Delivery, type DeliveryResult, type Endpoint } from './webhooks.js';
import { deliver, envelope, type Post, type Resolve } from '../webhooks/transport.js';
import type { SigningVault } from '../webhooks/secrets.js';

export interface WorkerPorts {
  readonly kv: KeyValueStore;
  readonly vault: SigningVault;
  readonly clock?: () => number;
  readonly resolve?: Resolve;
  readonly post?: Post;
  readonly retry: (key: Key, seconds: number) => Promise<void>;
}
const stamp = (ms: number) => new Date(ms).toISOString();
const leaseMs = 30_000;
const fiveDays = 5 * 86_400_000;
const delays = [5, 300, 1800, 7200, 21_600, 43_200];
const waitSeconds = (n: number) => delays[n - 1] ?? 86_400;
const raced = (error: unknown) => error instanceof ConditionFailedError || error instanceof TransactionConflictError;
const slotKey = (scope: TenantScope, endpoint: string, slot: number) =>
  ({ pk: partition(scope), sk: 'WESLOT#' + endpoint + '#' + slot });
const deliveryCheck = (record: Delivery) => when.and(when.eq('id', record.id), when.eq('state', record.state),
  when.eq('attempt', record.attempt), when.eq('next_attempt_at', record.next_attempt_at!));
const index = (key: Key, next: string) => ({ next_attempt_at: next, ...gsi2('DUE', shardOf(key), next, key) });
const drop = ['gsi2pk', 'gsi2sk', 'slot', 'fence'];
type Reason = NonNullable<Endpoint['disabled_reason']>;

export function deliveryWorker(ports: WorkerPorts) {
  const { kv, vault } = ports;
  const clock = ports.clock ?? Date.now;
  const repo = new Repository(kv);

  async function disable(scope: TenantScope, row: Endpoint, reason: Reason, now: number, completion?: WriteOp[]) {
    const company = await repo.company(scope);
    if (!company) throw new Error('Webhook company unavailable');
    const unit = repo.unitOfWork(scope, { type: 'system', name: 'webhook_delivery' }, company.sandbox_only ? { sandbox: true } : {});
    if (completion) unit.include(completion, 'delivery');
    const guard = when.and(when.eq('version', row.version), when.eq('status', 'enabled'));
    unit.update(keys.entity(scope, 'WE', row.id), {
      set: { status: 'disabled', disabled_reason: reason, disabled_incident: randomUUID(), updated: stamp(now), version: row.version + 1 },
    }, { when: reason === 'failed' ? when.and(guard, when.eq('failures', row.failures!), when.eq('failure_since', row.failure_since!)) : guard, label: 'endpoint' });
    try {
      await unit.commit({ event: { type: 'webhook_endpoint.disabled', object: { id: row.id, reason } },
        audit: { action: 'webhook_endpoint.disable', target: row.id, details: { reason } } });
    } catch (error) {
      // A newer endpoint version owns the current configuration.
      if (completion || !(error instanceof UnitOfWorkConflict)) throw error;
    }
  }

  async function earlier(key: Key, record: Delivery, next?: string) {
    const set = next ? { state: 'pending', ...index(key, next) } : { state: 'cancelled', next_attempt_at: null };
    try {
      await kv.update(key, { set, remove: next ? ['slot', 'fence'] : drop }, deliveryCheck(record));
    } catch (error) {
      if (!raced(error)) throw error;
    }
  }

  /** Two expiring slots survive a Lambda timeout. A stale completion is fenced on both rows. */
  async function claim(scope: TenantScope, key: Key, record: Delivery, row: Endpoint, now: number) {
    const fence = randomUUID();
    const until = stamp(now + leaseMs);
    const attempt = record.attempt + 1;
    const pending = { number: attempt, attempted_at: stamp(now), secret_version: row.secret_version,
      result: 'interrupted' as const, status_code: null };
    for (const slot of [0, 1]) {
      const holder = slotKey(scope, row.id, slot);
      try {
        await kv.transact([
          { check: keys.entity(scope, 'WE', row.id), when: when.and(when.eq('version', row.version), when.eq('status', 'enabled')) },
          { put: { ...holder, tenant: stampOf(scope), fence, until, ttl: Math.floor(now / 1000) + 86_400 }, when: when.or(when.itemAbsent, when.le('until', stamp(now))) },
          { update: key, when: deliveryCheck(record), changes: { set: { state: 'sending', ...index(key, until),
            attempts: [...record.attempts, pending], attempt, slot, fence } } },
        ]);
        return { holder, fence, pending, attempt };
      } catch (error) {
        if (!raced(error)) throw error;
        if (error instanceof ConditionFailedError && (error.failed.includes(0) || error.failed.includes(2))) return;
      }
    }
    const at = stamp(now + 5000);
    await earlier(key, record, at);
    await ports.retry(key, 5);
  }

  async function run(key: Key) {
    const stored = await kv.get(key);
    if (!stored) return;
    const item = outboxItem(stored);
    if (item?.kind !== 'delivery' || key.pk !== stored.pk || key.sk !== stored.sk) throw new Error('Invalid delivery key');
    const scope = item.scope;
    const record = deliveryRecord.parse(stored);
    if (record.state !== 'pending' && record.state !== 'sending') return;
    if (record.next_attempt_at === null || (key.sk !== keys.delivery(scope, record.endpoint, record.event).sk
      && key.sk !== keys.delivery(scope, record.endpoint, record.id).sk)) throw new Error('Invalid delivery reference');
    const start = clock();
    if (record.next_attempt_at > stamp(start)) return;
    const endpointKey = keys.entity(scope, 'WE', record.endpoint);
    const [target, eventRow] = await Promise.all([repo.read(scope, endpointKey), repo.entity(scope, 'EVT', record.event)]);
    const row = endpoint(scope, target);
    const event = eventRow && project(scope, eventRow);
    if (!row || row.status !== 'enabled' || !event || event.type !== record.event_type ||
      (event.type === 'webhook_endpoint.test' ? event.data.id !== row.id : !row.enabled_events.includes(event.type))) {
      return earlier(key, record);
    }
    if (!await activeSubscriber(repo, scope, row, start)) {
      await disable(scope, row, 'grant_revoked', start);
      return earlier(key, record);
    }
    if (row.blocked_until && row.blocked_until > stamp(start)) return earlier(key, record, row.blocked_until);
    if (record.attempt >= 32) return earlier(key, record);
    const lock = await claim(scope, key, record, row, start);
    if (!lock) return;
    let outcome: { result: DeliveryResult; status_code: number | null } = { result: 'unavailable', status_code: null };
    let cancelled = false;
    try {
      const secrets = [await vault.open(scope, row.id, row.secret_version, row.ciphertext)];
      if (row.previous && row.previous.until > stamp(clock())) {
        secrets.push(await vault.open(scope, row.id, row.previous.version, row.previous.ciphertext));
      }
      const current = endpoint(scope, await repo.read(scope, endpointKey));
      const at = clock();
      // Recheck after network IO to KMS. Never send a queued event to a replacement URL.
      if (!current || current.status !== 'enabled') cancelled = true;
      else if (current.version === row.version && at < start + leaseMs - 7000) {
        if (await activeSubscriber(repo, scope, current, at)) {
          outcome = await deliver(current.url, envelope(event, record.id, secrets, new Date(at)), {
            ...(ports.resolve ? { resolve: ports.resolve } : {}), ...(ports.post ? { post: ports.post } : {}),
          });
        } else {
          await disable(scope, current, 'grant_revoked', at);
          cancelled = true;
        }
      }
    } catch {
      // Keep error bodies, provider diagnostics, URLs and signing material out of storage and Lambda logs.
    }
    const done = clock();
    const success = outcome.result === 'ok';
    const permanent = outcome.status_code === 410;
    const wait = waitSeconds(lock.attempt);
    const attempts = [...record.attempts, { ...lock.pending, ...outcome }];
    const state = cancelled ? 'cancelled' : success ? 'delivered' : permanent || done - Date.parse(record.created) >= fiveDays ? 'failed' : 'pending';
    const next = state === 'pending' ? stamp(done + wait * 1000) : undefined;
    const set = { attempts, state, ...(next ? index(key, next) : { next_attempt_at: null }) };
    // Persist the attempt, release the slot and advance the breaker together. An administratively
    // changed endpoint (or a simultaneous successful delivery) cannot be overwritten by a stale health snapshot.
    for (let race = 0; race < 4; race++) {
      const current = endpoint(scope, await repo.read(scope, endpointKey));
      const ops: WriteOp[] = [
        { update: key, changes: { set, remove: next ? ['slot', 'fence'] : drop }, when: when.eq('fence', lock.fence) },
        { update: lock.holder, changes: { set: { until: stamp(done) }, remove: ['fence'] }, when: when.eq('fence', lock.fence) },
      ];
      let deactivate: Reason | undefined;
      if (!cancelled && current && current.version === row.version && current.status === 'enabled') {
        const failures = (current.failures ?? 0) + 1;
        const since = current.failure_since ?? stamp(done);
        if (permanent) deactivate = 'gone';
        else if (!success && done - Date.parse(since) >= fiveDays) deactivate = 'failed';
        const cooldown = failures >= 5 ? stamp(done + Math.min(3_600_000, 30_000 * 2 ** (failures - 5))) : undefined;
        if (!deactivate) ops.push({
          update: endpointKey,
          changes: success ? { remove: ['failures', 'failure_since', 'blocked_until'] } :
            { set: { failures, failure_since: since, ...(cooldown ? { blocked_until: cooldown } : {}) } },
          when: when.and(when.eq('version', row.version), current.failures === undefined ? when.notExists('failures') : when.eq('failures', current.failures)),
        });
      }
      try {
        // A terminal HTTP response and the disable audit must survive a crash together.
        if (deactivate && current) await disable(scope, current, deactivate, done, ops);
        else await kv.transact(ops);
      } catch (error) {
        if (error instanceof ConditionFailedError && (error.failed.includes(0) || error.failed.includes(1))) return;
        if (error instanceof UnitOfWorkConflict && error.labels.includes('delivery')) return;
        if ((raced(error) || error instanceof UnitOfWorkConflict) && race < 3) continue;
        throw error;
      }

      if (next && wait <= 900) await ports.retry(key, wait);
      return;
    }
  }
  return { run };
}
