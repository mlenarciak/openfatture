import type { Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain/civil-date';
import { z } from 'zod';
import { COMPANY_ID, keys, usageQuery, type Storage, type TenantScope } from '../repo/index.js';
import { installationId } from '../repo/installations.js';
import { period, usageItem } from '../repo/usage.js';
import { canonical } from './canonical.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { readRows } from './period-sources.js';

const count = z.int().nonnegative();
const totals = z.object({
  records: count, units: count,
  outbound_queued: count.describe('First queue entries. Counts activity even in test.'),
  inbound_received: count.describe('Distinct incoming files. Counts activity even in test.'),
  via_installation: count.describe('Records attributed to an installed application.'),
  direct: count.describe('Records without an installation. Includes channel arrivals.'),
});
type Totals = z.output<typeof totals>;
const zero = (): Totals => ({ records: 0, units: 0, outbound_queued: 0, inbound_received: 0, via_installation: 0, direct: 0 });
const empty = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', period: '2026-12', livemode: false, installation: null };
export const summary = z.object({
  object: z.literal('usage_summary'), company: z.string().regex(COMPANY_ID), period, livemode: z.boolean(),
  installation: installationId.nullable().describe('Effective filter. Null means all activity. App keys are always pinned.'),
  chargeable: z.literal(false), observed_at: z.iso.datetime(), totals,
  days: z.array(totals.extend({ date: z.iso.date() })).max(31).describe('Active calendar days in Europe/Rome, oldest first.'),
  records_sha256: z.string().regex(/^[0-9a-f]{64}$/).describe('SHA-256 of canonical UTF-8 JSON with company, period, livemode, installation and the ordered records array.'),
}).meta({ id: 'UsageSummary', examples: [{
  object: 'usage_summary', ...empty, chargeable: false, observed_at: '2026-12-20T08:00:00.000Z',
  totals: zero(), days: [], records_sha256: sha256(canonical({ ...empty, records: [] })),
}] });

const damaged = () => new ProblemError('service_unavailable');
export function usageRecord(scope: TenantScope, month: string, item: Item, installation?: string) {
  const result = usageItem.safeParse(item);
  if (!result.success) throw damaged();
  const record = result.data;
  const key = keys.usage(scope, month, record.created, record.resource);
  const day = todayInRome(new Date(record.created));
  if (record.period !== month || day.slice(0, 7) !== month || record.livemode !== (scope.mode === 'live') ||
      record.company !== scope.company || item.pk !== key.pk || item.sk !== key.sk || record.units !== (record.livemode ? 1 : 0) ||
      !record.resource.startsWith(record.kind === 'inbound_received' ? 'rin_' : 'inv_') ||
      (installation && record.installation !== installation) || (record.installation && !record.key)) throw damaged();
  return { record, day };
}

async function observe(storage: Storage, scope: TenantScope, month: string, installation?: string) {
  const { journal } = await readRows(storage, scope, true, [month], usageQuery);
  const group = { company: scope.company, period: month, livemode: scope.mode === 'live', installation: installation ?? null };
  const overall = zero();
  const days = new Map<string, Totals>();
  const resources = new Set<string>();
  const records = [];
  for (const raw of journal[month]) {
    if (installation && raw.installation !== installation) continue;
    const { record, day } = usageRecord(scope, month, raw, installation);
    if (resources.has(record.resource)) throw damaged();
    resources.add(record.resource);
    records.push(record);
    const daily = days.get(day) ?? zero();
    for (const row of [daily, overall]) {
      row.records++;
      row.units += record.units;
      row[record.kind]++;
      row[record.installation ? 'via_installation' : 'direct']++;
    }
    days.set(day, daily);
  }
  return { ...group, totals: overall, days: [...days].map(([date, counts]) => ({ date, ...counts })),
    records_sha256: sha256(canonical({ ...group, records })) };
}

/** A read-only observation. A reporting error must never block sending, incoming evidence or receipt processing. */
export async function monthlyUsage(storage: Storage, scope: TenantScope, month: string, installation?: string) {
  const first = await observe(storage, scope, month, installation);
  const second = await observe(storage, scope, month, installation);
  if (first.records_sha256 !== second.records_sha256) throw new ProblemError('usage_changed');
  return first;
}
