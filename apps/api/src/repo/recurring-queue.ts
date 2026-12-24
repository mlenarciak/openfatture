import type { Key, KeyValueStore, StartKey } from '@openfatture/storage';
import { COMPANY_ID } from './ids.js';
import { gsi2, keys, shardOf } from './keys.js';
import type { Repository } from './index.js';
import { tenantScope, type Mode, type TenantScope } from './scope.js';

export function scheduleIndex(scope: TenantScope, id: string, day: string) {
  const key = keys.entity(scope, 'RCR', id);
  return gsi2('RECUR', shardOf(key), day, key);
}

/** Keys-only projections are untrusted hints. Re-read the company root and the branded
 * mode record before acting. Never accept an account, request payload or actor from a job. */
function scheduledKey(key: Key) {
  const [prefix, company, mode, rest] = key.pk.split('#');
  if (prefix !== 'CMP' || !company || !COMPANY_ID.test(company) || (mode !== 'test' && mode !== 'live') ||
      rest !== undefined || !/^RCR#rcr_[0-9A-HJKMNP-TV-Z]{26}$/.test(key.sk)) return;
  return { company, mode: mode as Mode, id: key.sk.slice(4) };
}

export function duePage(kv: KeyValueStore, shard: number, day: string, after?: StartKey) {
  return kv.query({ index: 'gsi2', pk: 'RECUR#' + shard, sk: { lt: day + '~' }, limit: 32, ...(after ? { after } : {}) });
}

export async function scheduledSource(repo: Repository, key: Key) {
  const hint = scheduledKey(key);
  if (!hint) throw new Error('Invalid recurring draft index key');
  const company = await repo.companyRecord(hint.company);
  if (!company || (company.sandbox_only && hint.mode === 'live')) throw new Error('Recurring draft company mismatch');
  const scope = tenantScope({ account: company.account, company: company.id, mode: hint.mode });
  return { company, scope, raw: await repo.entity(scope, 'RCR', hint.id) };
}
