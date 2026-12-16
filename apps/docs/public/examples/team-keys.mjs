// OpenFatture · Node 22.12+ · npm run dev:pilot in a separate terminal.
// This example uses a fresh in-memory sandbox and five separate test credentials.
// It never reads your real API key, sends an email or connects to a hosted API.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const port = Number(process.env.API_PORT || 3001);
assert(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid API_PORT');
const origin = 'http://127.0.0.1:' + port;
const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(30_000) });
const health = await fetch(origin + '/health', options()).then(r => r.json());
assert(health.service === 'openfatture-api' && health.mode === 'demo' && health.localPilot === true, 'Start npm run dev:pilot first');

// Keep credentials in memory. Report only status, stable problem code and request ID on failure.
async function api(token, method, path, body, extra = {}, expected) {
  const headers = { Authorization: 'Bearer ' + token, 'OpenFatture-Version': '2026-12-01', ...extra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const reply = await fetch(origin + '/v1' + path, { ...options(), method, headers, body: JSON.stringify(body) });
  const data = reply.status === 204 ? null : await reply.json();
  if (expected ? reply.status !== expected : !reply.ok) {
    throw new Error([method, path, reply.status, data?.code, reply.headers.get('request-id')].join(' '));
  }
  if (data?.livemode !== undefined) assert.equal(data.livemode, false);
  return { data, etag: reply.headers.get('etag') };
}
const once = () => ({ 'Idempotency-Key': randomUUID() });
const version = etag => {
  assert(etag, 'Missing ETag');
  return { 'If-Match': etag };
};
const expires = minutes => new Date(Date.now() + minutes * 60_000).toISOString();

// Only the owner sets up the company and the management key.
const { data: company } = await api('demo', 'POST', '/companies', {
  sandbox_only: true, preset: 'forfettario_professional', display_name: 'Studio API · RF19',
}, once());
assert.equal(company.sandbox_only, true);
const selected = { 'OpenFatture-Company': company.id };
const manager = await api('demo', 'POST', '/api_keys', {
  name: 'Local provisioning', kind: 'management', expires_at: expires(30),
  scopes: ['members:invite', 'keys:create', 'keys:rotate', 'keys:revoke'],
  grantable_scopes: ['customers:write', 'invoices:write', 'invoices:issue', 'invoices:send'],
  grantable_modes: ['test'],
}, { ...selected, ...once() });
const provision = manager.data.secret;
assert(provision.startsWith('of_manage_'));
async function issue(name, scopes) {
  // For a retry, reuse the original body and idempotency key. A secret is returned only once.
  const key = await api(provision, 'POST', '/api_keys', { name, scopes, mode: 'test', expires_at: expires(15) }, once());
  assert(key.data.secret.startsWith('of_test_'));
  return key;
}

let result;
try {
  // Membership spans the company. Here the company itself is a test-only sandbox.
  const invitations = '/companies/' + company.id + '/invitations';
  const { data: invite } = await api(provision, 'POST', invitations, {
    email: 'archivio@example.invalid', role: 'member', scopes: ['invoices:read'], send_email: false,
  });
  assert.equal(invite.delivery, 'in_app');
  await api(provision, 'DELETE', invitations + '/' + invite.invitation.id);
  await api(provision, 'GET', '/invoices', undefined, {}, 403);

  const crm = await issue('CRM', ['customers:write']);
  const orders = await issue('Orders', ['customers:read', 'invoices:write']);
  const billing = await issue('Billing', ['invoices:issue']);
  const dispatch = await issue('Dispatch', ['invoices:send']);
  const archive = await issue('Archive', ['invoices:read']);
  console.log('Provisioned five test keys. Withdrew the in-app invitation.');

  // The CRM shares a customer ID with the order system.
  const { data: customer } = await api(crm.data.secret, 'POST', '/customers', {
    type: 'it_business', name: 'Cliente di prova SRL', vat_number: '73251871999',
    address: { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' },
    delivery: { recipient_code: 'RC00000' },
  });
  await api(crm.data.secret, 'GET', '/invoices', undefined, {}, 403);
  const draft = await api(orders.data.secret, 'POST', '/invoices', {
    customer: customer.id, lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
  });
  const path = '/invoices/' + draft.data.id;
  const total = draft.data.totals.document_total;
  assert.equal(total, '1042.00');
  const confirm = { expected_total: total };
  await api(orders.data.secret, 'POST', path + '/finalize', confirm, version(draft.etag), 403);
  const issued = await api(billing.data.secret, 'POST', path + '/finalize', confirm, version(draft.etag));
  await api(dispatch.data.secret, 'GET', path, undefined, {}, 403);
  await api(dispatch.data.secret, 'POST', path + '/send', {
    ...confirm, test_scenario: { outcome: 'RC' },
  }, version(issued.etag));
  console.log('Confirmed four permission boundaries. Queued simulated dispatch.');

  // Rotate the archive key without overlap. Poll the invoice with its replacement, never repeat the send.
  const archivePath = '/api_keys/' + archive.data.key.id;
  const replacement = await api(provision, 'POST', archivePath + '/roll', { overlap_hours: 0 },
    { ...version(archive.etag), ...once() });
  await api(archive.data.secret, 'GET', '/me', undefined, {}, 401);
  let invoice;
  for (let attempt = 0; attempt < 20; attempt++) {
    await wait(250 + attempt * 50);
    invoice = (await api(replacement.data.secret, 'GET', path)).data;
    if (!['submitting', 'submitted'].includes(invoice.status)) break;
  }
  assert.equal(invoice.status, 'delivered');
  await api(provision, 'DELETE', archivePath, undefined, version(replacement.etag));
  await api(replacement.data.secret, 'GET', '/me', undefined, {}, 401);
  result = { company: company.id, invoice: invoice.id, status: invoice.status, total, livemode: invoice.livemode };
} finally {
  // Owners can disable all dependent keys together, even after an interrupted request.
  await api('demo', 'DELETE', '/api_keys/' + manager.data.key.id, undefined, { ...selected, ...version(manager.etag) });
}
await api(provision, 'GET', '/me', undefined, {}, 401);
console.log(JSON.stringify(result));
