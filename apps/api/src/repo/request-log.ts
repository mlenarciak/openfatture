import { when, type Item, type KeyValueStore } from '@openfatture/storage';
import { z } from 'zod';
import { API_KEY_ID } from './credential-policy.js';
import { keys } from './keys.js';
import { assertIssued, COMPANY_ID, owns, stampOf, type TenantScope } from './scope.js';
import { ttlFor } from './ttl.js';

// Construct the complete record from a fixed set of fields. No body, URL, path, headers,
// resource IDs, error detail, user subject or credential material belong in diagnostics.
export const requestLogFields = z.object({
  object: z.literal('request_log'),
  id: z.string().regex(/^req_[0-9A-HJKMNP-TV-Z]{26}$/).describe('The server-generated Request-Id.'),
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  api_key_id: z.string().regex(API_KEY_ID).describe('The public identifier of the calling company key. Never a secret.'),
  method: z.enum(['GET', 'HEAD', 'POST', 'PATCH', 'DELETE']),
  operation_id: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,95}$/).describe('The operationId from the API contract.'),
  api_version: z.iso.date(),
  status: z.int().min(100).max(599),
  duration_ms: z.int().nonnegative().describe('Server time through response preparation, in milliseconds.'),
  idempotent_replayed: z.boolean().describe('Whether the response carried Idempotent-Replayed: true.'),
  recorded_at: z.iso.datetime(), expires_at: z.iso.datetime(),
});

type Input = Omit<z.output<typeof requestLogFields>, 'company' | 'livemode' | 'object' | 'recorded_at' | 'expires_at'>;

/** Ephemeral observations only. They never participate in an invoice or usage transaction. */
export class RequestLog {
  constructor(private readonly kv: KeyValueStore) {}

  async record(scope: TenantScope, data: Input, now: number) {
    assertIssued(scope);
    const { ttl } = ttlFor('requestLog', now);
    const row = requestLogFields.parse({
      ...data, company: scope.company, livemode: scope.mode === 'live', object: 'request_log',
      recorded_at: new Date(now).toISOString(), expires_at: new Date(ttl * 1000).toISOString(),
    });
    await this.kv.put({ ...keys.entity(scope, 'REQ', row.id), ...row, tenant: stampOf(scope), ttl }, when.itemAbsent);
  }
}

export function asRequestLog(scope: TenantScope, item: Item, now: number) {
  const result = requestLogFields.safeParse(item);
  const tenant = item.tenant as { company?: string; mode?: string } | undefined;
  if (!result.success || !owns(scope, item) || tenant?.company !== scope.company || tenant.mode !== scope.mode) return;
  const row = result.data;
  const key = keys.entity(scope, 'REQ', row.id);
  const { ttl } = ttlFor('requestLog', Date.parse(row.recorded_at));
  if (key.pk !== item.pk || key.sk !== item.sk || row.company !== scope.company || row.livemode !== (scope.mode === 'live') ||
      item.ttl !== ttl || Date.parse(row.expires_at) !== ttl * 1000 || ttl * 1000 <= now) return;
  return row;
}
