import { z } from 'zod';
import { when } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { keys } from './keys.js';
import { COMPANY_ID, OBJECT_ID, stampOf, type TenantScope } from './scope.js';
import { installationId } from './installations.js';
import type { Actor, UnitOfWork } from './unit-of-work.js';

export const period = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);
export const usageItem = z.object({
  object: z.literal('usage_record'), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  period, created: z.iso.datetime(), kind: z.enum(['outbound_queued', 'inbound_received']),
  resource: z.string().regex(OBJECT_ID), installation: installationId.nullable(),
  key: z.string().regex(OBJECT_ID).nullable(), units: z.union([z.literal(1), z.literal(0)]), chargeable: z.literal(false),
});

/** A first committed queue entry or a distinct immutable incoming file. This measurement is independent of the later
 * provider lifecycle. An acknowledgement, correction, receipt or delivery retry cannot add units. Never debit a balance.
 */
export function recordUsage(unit: UnitOfWork, scope: TenantScope, actor: Actor, kind: z.output<typeof usageItem>['kind'],
  resource: string, created: string) {
  const month = todayInRome(new Date(created)).slice(0, 7);
  const live = scope.mode === 'live';
  const record = usageItem.parse({
    object: 'usage_record', company: scope.company, livemode: live, period: month, created,
    kind, resource, installation: actor.type === 'api_key' ? actor.installation ?? null : null,
    key: actor.type === 'api_key' ? actor.key : null, units: live ? 1 : 0, chargeable: false,
  });
  unit.put({ ...keys.usage(scope, month, created, resource), tenant: stampOf(scope), ...record }, { when: when.itemAbsent, label: 'usage' });
}
