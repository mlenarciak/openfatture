import { createHash } from 'node:crypto';
import type { Item, Key, KeyValueStore } from '@openfatture/storage';
import { z } from 'zod';
import { installationId } from './installations.js';
import { OBJECT_ID } from './ids.js';
import { keys, partition, gsi2, shardOf } from './keys.js';
import { owns, stampOf, type TenantScope } from './scope.js';
import { ttlFor } from './ttl.js';
import { ulid } from '../v1/context.js';
import type { EventType } from '../events/types.js';

import { WEBHOOK_TOPICS } from '@openfatture/domain/access';

export const TOPICS = WEBHOOK_TOPICS satisfies readonly EventType[];
export const topic = z.enum(TOPICS);
export type Topic = typeof TOPICS[number];
export const deliveryTopic = z.enum([...TOPICS, 'webhook_endpoint.test']);
export const eventId = z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/);
export const endpointId = z.string().regex(/^we_[0-9A-HJKMNP-TV-Z]{26}$/);
export const deliveryId = z.string().regex(/^dlv_[0-9A-HJKMNP-TV-Z]{26}$/);
// Keep the contract's array bound stable as new event types ship. Unknown names and duplicates are rejected.
export const subscriptions = z.array(topic).min(1).max(64).refine(items => new Set(items).size === items.length);
export const resourceAction = (name: Topic) => {
  if (name.startsWith('customer.')) return 'customers.read';
  if (name.startsWith('product.')) return 'products.read';
  if (name.startsWith('received_invoice.') || name.startsWith('purchase.') || name === 'payable.updated') return 'received_invoices.read';
  return 'invoices.read';
};

const iso = z.iso.datetime();
const natural = z.int().positive();
const optionalVersion = natural.nullable();
const identifier = z.string().regex(OBJECT_ID);
export const publicEvent = z.object({
  object: z.literal('event'), id: eventId, type: deliveryTopic, created: iso,
  company: identifier, livemode: z.boolean(), api_version: z.literal('2026-12-01'),
  data: z.object({
    id: identifier, version: optionalVersion, revision: natural.optional().describe('Invoice revision, when present in the event.'),
    attempt: natural.optional().describe('Transmission attempt number for this invoice, when available.'),
    body_index: z.int().nonnegative().optional().describe('One-based body of a received document. Zero for a file-level decision.'),
  }),
});
export type PublicEvent = z.output<typeof publicEvent>;

/** Never spread a business snapshot. Many internal events include customer names, verification or transmission data. */
export function project(scope: TenantScope, event: Item): PublicEvent | undefined {
  if (!owns(scope, event) || event.pk !== partition(scope) || event.sk !== 'EVT#' + event.id || event.object !== 'event') return;
  const type = deliveryTopic.safeParse(event.type);
  if (!type.success) return;
  const parsed = z.object({ object: z.object({
    id: identifier.optional(), invoice: identifier.optional(), version: natural.optional(), revision: natural.optional(),
    body_index: z.int().nonnegative().optional(), attempt: natural.optional(), sdi: z.object({ best_attempt: natural.optional() }).nullish(),
  }) }).safeParse(event.data);
  if (!parsed.success) return;
  const obj = parsed.data.object;
  const id = type.data === 'sdi_notification.received' ? obj.invoice : obj.id;
  if (!id) return;
  const invoice = type.data.startsWith('invoice.') || type.data === 'sdi_notification.received' || type.data === 'transmission_exception.acknowledged';
  const attempt = obj.attempt ?? obj.sdi?.best_attempt;
  return publicEvent.parse({
    object: 'event', id: event.id, type: type.data, created: event.created, company: scope.company,
    livemode: scope.mode === 'live', api_version: '2026-12-01', data: { id, version: obj.version ?? null, ...(invoice && obj.revision ? { revision: obj.revision } : {}), ...(invoice && attempt ? { attempt } : {}),
      ...((type.data === 'received_invoice.reviewed' || type.data.startsWith('purchase.')) && obj.body_index !== undefined ? { body_index: obj.body_index } : {}) },
  });
}

export const publicEndpoint = z.object({
  object: z.literal('webhook_endpoint'), id: endpointId, installation: installationId.optional(), url: z.string().max(512), description: z.string().max(100),
  enabled_events: subscriptions, status: z.enum(['enabled', 'paused', 'disabled']),
  disabled_reason: z.enum(['gone', 'failed', 'grant_revoked']).nullable(),
  created: iso, updated: iso, livemode: z.boolean(), version: natural, secret_version: natural,
});
export const endpointRecord = publicEndpoint.extend({
  ciphertext: z.string().min(1).max(8192),
  // Only a company operational credential can establish a grant-bound subscription.
  owner: z.discriminatedUnion('type', [
    z.object({ type: z.literal('user'), subject: z.string().min(1).max(128) }),
    z.object({ type: z.literal('api_key'), key: identifier }),
  ]),
  previous: z.object({ ciphertext: z.string().max(8192), version: natural, until: iso }).optional(),
  // Stable across edits and signing-key rolls, replaced on the next automatic disable.
  disabled_incident: z.uuid().optional(),
  failures: z.int().nonnegative().optional(), failure_since: iso.optional(), blocked_until: iso.optional(),
});
export type Endpoint = z.output<typeof endpointRecord>;
export function endpoint(scope: TenantScope, item?: Item) {
  if (!item || item.pk !== partition(scope) || !owns(scope, item)) return;
  const row = endpointRecord.parse(item);
  if (item.sk !== 'WE#' + row.id || row.livemode !== (scope.mode === 'live')) return;
  return row;
}

export const deliveryResult = z.enum(['ok', 'http_error', 'network', 'timeout', 'unsafe_url', 'interrupted', 'unavailable']);
export type DeliveryResult = z.output<typeof deliveryResult>;
const attempt = z.object({
  number: natural, attempted_at: iso, secret_version: natural, status_code: z.int().min(100).max(599).nullable(), result: deliveryResult,
});
export const publicDelivery = z.object({
  object: z.literal('webhook_delivery'), id: deliveryId, endpoint: endpointId, event: eventId, event_type: deliveryTopic,
  state: z.enum(['pending', 'sending', 'delivered', 'failed', 'cancelled']), attempt: z.int().nonnegative(),
  next_attempt_at: iso.nullable(), created: iso, replay_of: deliveryId.nullable(), attempts: z.array(attempt),
});
export const deliveryRecord = publicDelivery.extend({ ttl: natural, fence: z.string().optional(), slot: z.int().min(0).max(1).optional() });
export type Delivery = z.output<typeof deliveryRecord>;
export const referenceKey = (scope: TenantScope, id: string): Key => ({ pk: partition(scope), sk: 'DREF#' + deliveryId.parse(id) });
export const countKey = (scope: TenantScope): Key => ({ pk: partition(scope), sk: 'WECOUNT' });
export function deliveryPair(scope: TenantScope, id: string, event: Item, now: number, replay?: { previous?: string }): [Item, Item] {
  const created = new Date(now).toISOString();
  const locator = 'dlv_' + ulid(now);
  // One initial delivery per subscriber and event. Replays use a new sort key and never rewrite the first delivery.
  const key = keys.delivery(scope, id, replay ? locator : String(event.id));
  const common = { tenant: stampOf(scope), id: locator, endpoint: id, event: event.id, event_type: event.type,
    ttl: Math.min(Number(event.ttl ?? Number.MAX_SAFE_INTEGER), ttlFor('delivery', now).ttl) };
  return [
    { ...key, ...gsi2('DUE', shardOf(key), created, key), ...common, object: 'webhook_delivery', state: 'pending',
      attempt: 0, next_attempt_at: created, created, replay_of: replay?.previous ?? null, attempts: [] },
    { ...referenceKey(scope, locator), ...common, target: key.sk },
  ];
}

/** Stream and sweep share the identical, strongly consistent subscription lookup. Test events have one target. */
export function subscribers(kv: KeyValueStore) {
  return async (scope: TenantScope, type: EventType, item?: Item) => {
    if (!item || !deliveryTopic.safeParse(type).success) return [];
    const event = project(scope, item);
    if (!event) return [];
    const page = await kv.query({ pk: partition(scope), sk: { prefix: 'WE#' }, consistent: true, limit: 17 });
    if (page.next || page.items.length > 16) throw new Error('Endpoint count exceeds the company limit');
    return page.items.flatMap(stored => {
      const row = endpoint(scope, stored);
      if (!row || row.status !== 'enabled' || row.created > event.created) return [];
      const match = event.type === 'webhook_endpoint.test' ? row.id === event.data.id : row.enabled_events.includes(event.type);
      return match ? [row.id] : [];
    });
  };
}

export function urlKey(scope: TenantScope, url: string): Key {
  return { pk: partition(scope), sk: 'WEURL#' + createHash('sha256').update(url).digest('hex') };
}

export function timelineQuery(scope: TenantScope, name: 'events' | 'webhook_endpoints' | 'webhook_deliveries', after?: string) {
  const prefix = { events: 'EVT#', webhook_endpoints: 'WE#', webhook_deliveries: 'DREF#' }[name];
  const sk = after ? { between: [prefix + eventId.parse(after) + '!', prefix + '~'] as const } : { prefix };
  return { pk: partition(scope), sk, order: name === 'webhook_deliveries' ? 'desc' as const : 'asc' as const };
}

export function deliveryKey(scope: TenantScope, ref: Item): Key | undefined {
  if (!owns(scope, ref) || ref.pk !== partition(scope) || ref.sk !== 'DREF#' + ref.id) return;
  const id = deliveryId.parse(ref.id);
  const target = endpointId.parse(ref.endpoint);
  const event = eventId.parse(ref.event);
  const key = keys.delivery(scope, target, ref.target === keys.delivery(scope, target, id).sk ? id : event);
  return key.sk === ref.target ? key : undefined;
}
