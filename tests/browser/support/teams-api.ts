// Used only by the multi-user Playwright fixture, with anonymous loopback port and memory storage.
// The verifier supplies synthetic users with test mailboxes. No external email or VAT lookup.
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, pathF } from '../../../apps/api/test/support/companies.js';

import { when } from '@openfatture/storage';
import { randomUUID } from 'node:crypto';
import { Outbox, outboxItem } from '../../../apps/api/src/repo/outbox.js';
import { subscribers } from '../../../apps/api/src/repo/webhooks.js';
import { deliveryWorker } from '../../../apps/api/src/repo/webhook-delivery.js';
import type { SigningVault } from '../../../apps/api/src/webhooks/secrets.js';

// The production worker and notification projection with an in-process sink. No DNS, KMS or outbound HTTP.
const saved = new Map<string, string>();
const vault: SigningVault = {
  async seal(_scope, _id, _version, secret) {
    const handle = randomUUID();
    saved.set(handle, secret);
    return handle;
  },
  async open(_scope, _id, _version, handle) { return saved.get(handle)!; },
};
const resolve = async () => ['93.184.216.34'];
const h = harness(undefined, { webhookAlerts: true, now: () => new Date(), worker: handle, webhooks: { resolve, vault } });
const outbox = new Outbox(h.kv, { subscribers: subscribers(h.kv) });
const worker = deliveryWorker({ kv: h.kv, vault, resolve, post: async () => 204, retry: async () => {} });
h.app.addHook('preHandler', async request => {
  if (!request.url.startsWith('/v1/webhook_deliveries?')) return;
  for await (const event of outbox.undispatched(new Date(Date.now() + 1).toISOString(), 'gsi2')) {
    if (event.type === 'webhook_endpoint.test') await outbox.dispatch(outboxItem(event)!);
  }
  for (const row of (await h.kv.scan({ filter: when.eq('object', 'webhook_delivery'), limit: 500 })).items) {
    if (row.object === 'webhook_delivery') await worker.run({ pk: row.pk, sk: row.sk });
  }
});
const company = await h.create('anna', pathF({ display_name: 'Studio Navigli' }));
const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
console.info(JSON.stringify({ api, company: company.id }));
