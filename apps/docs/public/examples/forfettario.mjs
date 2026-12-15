// OpenFatture · Node 22.12+ · run after npm run dev:pilot.
// One synthetic company per run in the disposable local API. No external requests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const port = Number(process.env.API_PORT || 3001);
assert(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid API_PORT');
const origin = 'http://127.0.0.1:' + port;
const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(30_000) });
const health = await fetch(origin + '/health', options()).then(r => r.json());
assert(health.service === 'openfatture-api' && health.mode === 'demo' && health.localPilot === true, 'Start npm run dev:pilot first');

const headers = {
  Authorization: 'Bearer demo',
  'OpenFatture-Version': '2026-12-01',
  'Accept-Language': 'en',
};
async function api(method, path, body, extraHeaders) {
  const request = { ...options(), method, headers: { ...headers, ...extraHeaders } };
  if (body !== undefined) {
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(body);
  }
  const response = await fetch(origin + '/v1' + path, request);
  const type = response.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await response.json() : await response.text();
  if (!response.ok) {
    console.error(method, path, response.status, data.code, data.request_id, data.errors);
    throw new Error(data.detail ?? response.statusText);
  }
  if (data.livemode !== undefined) assert.equal(data.livemode, false);
  return { data, etag: response.headers.get('etag') };
}

const setup = {
  profile: {
    segment: 'forfettario', legal_form: 'individual', activity_kind: 'professional', tax_regime: 'RF19',
    identity: { vat_number: '24729231993', tax_code: 'XXXMRA80A01H501D', name: { first_name: 'Mario', last_name: 'Xx' } },
    seat: { street: 'Via di Prova', city: 'Roma', postal_code: '00100', province: 'RM', country: 'IT' },
    contacts: { email: 'pilot@example.invalid' },
    social_security: { scheme: 'gestione_separata' },
    forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'charge_customer' },
    bank_accounts: [{ iban: 'IT11V9752326785511655992497', default: true }],
  },
  next_invoice_number: 7,
};
// Reuse the key if retrying this exact creation, including after a lost response.
const creation = { 'Idempotency-Key': randomUUID() };
const { data: company } = await api('POST', '/companies', setup, creation);
assert.equal((await api('POST', '/companies', setup, creation)).data.id, company.id);
headers['OpenFatture-Company'] = company.id;
headers['OpenFatture-Mode'] = 'test';
const { data: profile } = await api('GET', '/company/profile');
assert.equal(profile.livemode, false);
assert.equal(profile.profile.tax_regime, 'RF19');

const { data: customer } = await api('POST', '/customers', {
  type: 'it_business', name: 'Cliente di prova SRL', vat_number: '73251871999',
  address: { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' },
  delivery: { recipient_code: 'RC00000' }, client_reference_id: 'crm-1',
});
const input = {
  customer: customer.id,
  lines: [{ description: 'Consulenza di prova', unit_price: '1000.00' }],
  payment: { method: 'MP05', iban: profile.profile.bank_accounts.find(a => a.default).iban },
  client_reference_id: 'order-1',
};
const { data: preview } = await api('POST', '/invoices/preview', input);
assert.equal(preview.lines[0].vat.nature, 'N2.2');
assert.equal(preview.totals.social_security, '40.00');
assert.equal(preview.totals.stamp_duty_recharge, '2.00');
assert.equal(preview.totals.document_total, '1042.00');
console.log('Preview · EUR', preview.totals.document_total);
for (const warning of preview.warnings) console.log(warning.message);

const { data: check } = await api('POST', '/invoices/validate', input);
assert.equal(check.valid, true, JSON.stringify(check.errors));
assert.match(check.xml, /DOCUMENTO DI PROVA/);
const { data: draft, etag } = await api('POST', '/invoices', input);
assert.equal(draft.number, null);
assert(etag);
const path = '/invoices/' + draft.id;
const { data: numbered, etag: version } = await api('POST', path + '/finalize',
  { expected_total: preview.totals.document_total }, { 'If-Match': etag });
assert.equal(numbered.number, '7');
assert(version);
const { data: xml } = await api('GET', path + '/xml?redirect=false');
assert.equal(typeof xml, 'string', 'Expected the local XML response');
assert.match(xml, /DOCUMENTO DI PROVA/);
assert.match(xml, /<ImportoTotaleDocumento>1042\.00<\/ImportoTotaleDocumento>/);

// A queued attempt is not the final outcome. Poll the resource, never repeat the POST to poll.
const { data: sent } = await api('POST', path + '/send', { test_scenario: { outcome: 'RC' } }, { 'If-Match': version });
assert.equal(sent.status, 'submitting');
let invoice;
for (let i = 0; i < 20; i++) {
  await wait(250 + i * 50);
  invoice = (await api('GET', path)).data;
  if (!['submitting', 'submitted'].includes(invoice.status)) break;
}
assert.equal(invoice.status, 'delivered');
const { data: attempts } = await api('GET', path + '/transmissions');
assert.deepEqual(attempts.data.map(a => a.state), ['delivered']);
const { data: summary } = await api('GET', '/invoices/summary?year=' + invoice.date.slice(0, 4));
assert.equal(summary.complete, true);
assert.equal(summary.document_total, '1042.00');
console.log(JSON.stringify({ company: company.id, customer: customer.id, invoice: invoice.id,
  number: invoice.number, total: invoice.totals.document_total, status: invoice.status, livemode: invoice.livemode }));
