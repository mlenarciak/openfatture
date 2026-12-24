import { createHash, randomUUID } from 'node:crypto';
import { ConditionFailedError, TransactionConflictError, when, type Changes, type Condition, type Key, type KeyValueStore, type StartKey, type WriteOp } from '@openfatture/storage';
import { COMPANY_ID, invitationAddress, keys, Repository, tenantScope, WORK_SHARDS } from './index.js';
import { ownerCondition } from './owner.js';
import { alertIndex, currentOwner, preference } from './webhook-notifications.js';
import { endpoint, timelineQuery, type Endpoint } from './webhooks.js';

export interface AlertPorts {
  readonly kv: KeyValueStore;
  readonly clock?: () => number;
  /** A verified current mailbox for this exact subject, undefined for an unconfirmed account. */
  readonly verified: (subject: string) => Promise<string | undefined>;
  /** Must use a single attempt. Return true only if the provider accepted it. */
  readonly send: (address: string, locale: 'it' | 'en') => Promise<boolean>;
}

const period = 15 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const raced = (error: unknown) => error instanceof ConditionFailedError || error instanceof TransactionConflictError;
const fingerprint = (hook: Endpoint) => createHash('sha256').update(hook.id + '/' + (hook.disabled_incident ?? 'legacy')).digest('hex');

export function alertRunner({ kv, clock = Date.now, verified, send }: AlertPorts) {
  const repo = new Repository(kv, { clock });

  async function check(key: Key) {
    // The projected key is only a hint. Never take a subject, mailbox or authorization from the index.
    const [prefix, id, mode, extra] = key.pk.split('#');
    if (prefix !== 'CMP' || !id || !COMPANY_ID.test(id) || extra !== undefined ||
        (mode !== 'test' && mode !== 'live') || !/^WAS#[a-f0-9]{64}$/.test(key.sk)) throw new Error('Invalid alert key');
    const company = await repo.companyRecord(id);
    if (!company || (company.sandbox_only && mode === 'live')) throw new Error('Alert company unavailable');
    const scope = tenantScope({ account: company.account, company: id, mode });
    const row = preference(scope, key, await repo.read(scope, key));
    if (!row?.enabled || !row.next_check_at || row.next_check_at > iso(clock())) return 'stale' as const;
    // Any preference edit, including opt-out, replaces this random revision. Keep the worker's write
    // grant off subject, enabled and all fiscal attributes. Even singleton changes use TransactWriteItems.
    const guard = when.eq('alert_revision', row.alert_revision);
    const update = (changes: Changes, condition: Condition = guard) => kv.transact([{ update: key, changes, when: condition }]);
    const owner = await repo.companyMember(scope, row.subject);
    if (!currentOwner(row, owner)) {
      // Retire this job. A subsequent grant must give its own explicit consent.
      await update({ set: { alert_revision: randomUUID(), next_check_at: null }, remove: ['gsi2pk', 'gsi2sk'] });
      return 'retired' as const;
    }
    const page = await kv.query({ ...timelineQuery(scope, 'webhook_endpoints'), consistent: true, limit: 17 });
    if (page.next || page.items.length > 16) throw new Error('Invalid webhook endpoint count');
    const disabled = page.items.flatMap(item => {
      const hook = endpoint(scope, item);
      if (!hook) throw new Error('Invalid webhook endpoint');
      return hook.status === 'disabled' && hook.disabled_reason ? [hook] : [];
    });
    const seen = disabled.map(fingerprint);
    const fresh = disabled.filter(hook => !row.seen.includes(fingerprint(hook)));
    const next = (ms: number) => ({ alert_revision: randomUUID(), last_checked_at: iso(clock()), next_check_at: iso(ms), ...alertIndex(key, iso(ms)) });
    const tick = () => (Math.floor(clock() / period) + 1) * period;
    if (!fresh.length) {
      await update({ set: { ...next(tick()), seen, verification_pending: false } });
      return 'quiet' as const;
    }
    let unavailable = false;
    const address = invitationAddress.safeParse(await verified(owner.subject).catch(() => { unavailable = true; }));
    if (!address.success) {
      // Keep the incidents unconsumed. A later check must re-read grant, destination and mailbox.
      await update({ set: { ...next(tick()), verification_pending: true } });
      return unavailable ? 'failed' as const : 'pending' as const;
    }

    // Reserve all fresh incidents together. An opt-out, repair, grant change or competing worker wins
    // up to this transaction. After it wins, prefer a missed alert to a duplicate on lost acknowledgement.
    const attempt = { ...next(clock() + 4 * period), seen, verification_pending: false,
      last_attempted_at: iso(clock()), last_result: 'unconfirmed' };
    const fences: WriteOp[] = fresh.map(hook => ({
      check: keys.entity(scope, 'WE', hook.id),
      when: when.and(when.eq('status', 'disabled'), when.eq('version', hook.version), when.eq('disabled_reason', hook.disabled_reason!),
        hook.disabled_incident ? when.eq('disabled_incident', hook.disabled_incident) : when.notExists('disabled_incident')),
    }));
    await kv.transact([
      { check: keys.company(scope), when: when.eq('version', company.version) },
      { check: keys.companyMember(scope, owner.subject), when: ownerCondition(owner) },
      ...fences, { update: key, when: guard, changes: { set: attempt } },
    ]);
    const accepted = await send(address.data, row.locale).catch(() => false);
    if (!accepted) return 'unconfirmed' as const;
    try {
      await update({ set: { last_result: 'accepted', alert_revision: randomUUID() } }, when.eq('alert_revision', attempt.alert_revision));
    } catch (error) {
      // Do not restore an opt-out or overwrite a later preference.
      if (!raced(error)) throw error;
    }
    return 'accepted' as const;
  }

  async function process(key: Key) {
    try { return await check(key); }
    catch (error) {
      if (raced(error)) return 'stale' as const;
      throw error;
    }
  }

  async function sweep(stop: () => boolean = () => false) {
    const report = { accepted: 0, unconfirmed: 0, quiet: 0, retired: 0, pending: 0, stale: 0, failed: 0, stopped: false };
    const start = clock();
    const first = Math.floor(start / period) % WORK_SHARDS;
    for (let offset = 0; offset < WORK_SHARDS; offset++) {
      let after: StartKey | undefined;
      do {
        if (stop()) return { ...report, stopped: true };
        const page = await kv.query({ index: 'gsi2', pk: 'WHALERT#' + (first + offset) % WORK_SHARDS,
          sk: { lt: iso(start) + '~' }, limit: 32, ...(after ? { after } : {}) });
        for (const item of page.items) {
          if (stop()) return { ...report, stopped: true };
          try { report[await process({ pk: item.pk, sk: item.sk })]++; }
          catch { report.failed++; }
        }
        after = page.next;
      } while (after);
    }
    return report;
  }
  return { sweep, process };
}
