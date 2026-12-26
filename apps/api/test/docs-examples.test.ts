import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key } from '@openfatture/storage';
import { MemoryArtifacts } from '../src/artifacts.js';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore } from '../src/repo/index.js';
import { trials } from './support/self-invoice.js';
import { foreignTeam, confirm, preview as purchasePreview, sources as purchasesPath, drafts as selfPath } from './support/foreign-purchases.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { scheduleTeam, path as recurringPath } from './support/recurring.js';
import { deliveries, path as deliveryPath, url as noteUrl } from './support/delivery-notes.js';
import { harness, NOW } from './support/companies.js';

// Exercise the published snippets, including the PATCH between the two chapters. Never execute arbitrary Markdown.
// The only JavaScript imported is the committed, downloadable module. Its two exports must match both translations.
const docs = new URL('../../docs/', import.meta.url);
const moduleUrl = new URL('public/examples/http.mjs', docs);
const read = (locale: string, file: string) => readFileSync(new URL('src/content/docs/' + locale + '/api/' + file, docs), 'utf8');
const blocks = (text: string, lang: string) => text.split('```' + lang + '\n').slice(1).map(block => block.split('\n```')[0]!);
const examples = (text: string) => blocks(text, 'json').map(value => JSON.parse(value));
const inline = (text: string, key: string) => JSON.parse(text.split('`').find(value => value.startsWith('{"' + key + '":'))!);

it.each(['it', 'en'])('%s docs — use the API guide from profile settings through two sandbox outcomes and XML', async locale => {
  const requests = read(locale, 'requests.md');
  const records = read(locale, 'records.md');
  const invoices = read(locale, 'invoices.md');
  const simulator = read(locale, 'sandbox.mdx');
  const [problem] = examples(read(locale, 'errors.mdx'));
  const [company, restore, customer, product] = examples(records);
  const [invoice, register, delayedSend] = examples(invoices);
  const [rejection, delayed, notification] = examples(simulator);
  const [profileRequest] = blocks(records, 'http');
  const [profileRoute, profileChange] = profileRequest!.split('\n\n');
  expect(profileRoute).toContain('PATCH /v1/company/profile?mode=test HTTP/1.1');
  expect(profileRoute).toContain('Content-Type: application/merge-patch+json');
  expect(readFileSync(moduleUrl, 'utf8').trim()).toEqual([requests, invoices].map(text => 'export ' + blocks(text, 'js')[0]).join('\n\n'));
  const { readArtifact, pages } = await import(moduleUrl.href);
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const kv = new MemoryKV({ clock: () => clock });
  const artifacts = new MemoryArtifacts();
  const jobs: Key[] = [];
  const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => clock }), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  const api = harness(kv, { worker: handle, artifacts, now, dispatchJob: key => { jobs.push(key); } });
  const drain = async () => {
    expect(jobs).toHaveLength(1);
    clock++;
    await worker.run(jobs.shift()!);
  };
  const shared = api.as('author', { 'openfatture-version': '2026-12-01', 'accept-language': locale });
  const path = '/v1/invoices';
  const profile = '/v1/company/profile?mode=test';
  try {
    const noCompany = await api.call({ url: '/v1/customers', headers: { ...shared, 'openfatture-mode': 'test' } });
    expect(noCompany.json()).toEqual({ ...problem, request_id: noCompany.headers['request-id'] });
    const createCompany = { method: 'POST' as const, url: '/v1/companies', payload: company, headers: { ...shared, 'idempotency-key': 'docs-' + locale } };
    const created = await api.call(createCompany);
    expect(created.statusCode, created.body).toBe(201);
    const replay = await api.call(createCompany);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json().id).toBe(created.json().id);
    const headers = { ...shared, 'openfatture-company': created.json().id as string, 'openfatture-mode': 'test' };
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 200, etag?: string) => {
      clock++;
      const response = await api.call({
        method, url, ...(payload ? { payload } : {}),
        headers: { ...headers, ...(method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {}), ...(etag ? { 'if-match': etag } : {}) },
      });
      expect(response.statusCode, method + ' ' + url + ' ' + response.body.slice(0, 1000)).toBe(status);
      return response;
    };
    const get = async (url: string) => (await call('GET', url)).json();
    const update = async (url: string, change: object) => {
      const current = await call('GET', url);
      const etag = String(current.headers.etag);
      expect(etag).toMatch(/^"\d+"$/);
      return call('PATCH', url, change, 200, etag);
    };
    const initial = await call('GET', profile);
    const absorbing = await update(profile, JSON.parse(profileChange!));
    expect(absorbing.json().profile.forfettario.stamp_duty_policy).toBe('absorb');
    await call('PATCH', profile, restore, 412, String(initial.headers.etag));
    const saved = (await call('POST', '/v1/customers', customer, 201)).json();
    expect((await call('POST', '/v1/customers', customer, 409)).json().code).toBe('duplicate_client_reference');
    expect((await get('/v1/customers?client_reference_id=crm-1')).data[0].id).toBe(saved.id);
    expect((await get('/v1/customers?q=cliente')).data[0].id).toBe(saved.id);
    expect((await call('POST', '/v1/products', product, 201)).json()).toMatchObject(product);
    const opened = await call('POST', '/v1/numbering_series', register, 201);
    expect(opened.json()).toMatchObject({ code: '01', next_number: '213/01', is_default: false });
    expect((await get('/v1/numbering_series?year=2026')).data).toContainEqual(opened.json());
    expect(invoice.customer).toBe('cus_…');
    const body = { ...invoice, customer: saved.id };
    expect((await call('POST', path + '/preview', body)).json().totals.document_total).toBe('1040.00');
    await update(profile, restore);
    const preview = (await call('POST', path + '/preview', { ...body, target_total: '1042.00' })).json();
    expect(preview).toMatchObject({ sdi_blocked: false, livemode: false, target_total: { unit_price: '1000.00' }, totals: { document_total: '1042.00' } });
    const rules = await get('/v1/meta/rules');
    expect(preview.rules_version).toBe(rules.data[0].id + '+' + rules.data[0].sdi_rule_sets[0].id);
    expect((await call('POST', path + '/validate', body)).json()).toMatchObject({ valid: true });
    const draft = (await call('POST', path, body, 201)).json();
    const url = path + '/' + draft.id;
    expect(draft).toMatchObject({ status: 'draft', number: null });
    expect((await get(path + '?client_reference_id=order-2')).data[0].id).toBe(draft.id);
    expect((await call('POST', path, body, 409)).json().code).toBe('duplicate_client_reference');
    const act = async (action: string, data: object) => {
      const etag = (await call('GET', url)).headers.etag;
      return (await call('POST', url + action, data, 200, String(etag))).json();
    };
    const first = await act('/finalize', inline(invoices, 'expected_total'));
    expect(await act('/send', rejection)).toMatchObject({ status: 'submitting', transmission: { number: 1 } });
    await drain();
    expect(await get(url)).toMatchObject({ status: 'rejected', sdi: { errors: [{ code: '00305' }] } });
    await act('/reopen', {});
    await update(url, { lines: [{ ...body.lines[0], description: 'Consulenza corretta' }] });
    const numbered = await act('/finalize', inline(invoices, 'expected_total'));
    expect(numbered).toMatchObject({ number: first.number, date: first.date });
    await act('/send', inline(simulator, 'test_scenario'));
    await drain();
    expect((await get(url)).status).toBe('delivered');
    expect((await get(url + '/transmissions')).data.map((attempt: { state: string }) => attempt.state)).toEqual(['rejected', 'delivered']);
    const pdf = await call('GET', url + '/pdf?redirect=false');
    const copy = await readArtifact(new Response(new Uint8Array(pdf.rawPayload), { headers: { 'Content-Type': String(pdf.headers['content-type']) } }));
    expect(await copy.file.slice(0, 5).text()).toBe('%PDF-');
    const download = await call('GET', url + '/xml?redirect=false');
    const { file } = await readArtifact(new Response(download.body, { headers: { 'Content-Type': String(download.headers['content-type']) } }));
    const xml = await file.text();
    expect(xml).toContain('DOCUMENTO DI PROVA');
    expect(xml).toContain('<ImportoTotaleDocumento>1042.00</ImportoTotaleDocumento>');
    expect((await call('POST', '/v1/fatturapa/validate', { xml })).json()).toMatchObject({ valid: true });
    const second = (await call('POST', path, { ...body, client_reference_id: 'order-3' }, 201)).json();
    expect(delayedSend.test_scenario).toEqual(delayed.test_scenario);
    await call('POST', path + '/' + second.id + '/send', delayedSend);
    await drain();
    expect((await get(path + '/' + second.id)).status).toBe('submitted');
    const fire = '/v1/test_helpers/invoices/' + second.id + '/sdi_notifications';
    await call('POST', fire, notification, 202);
    await drain();
    expect((await get(path + '/' + second.id)).status).toBe('not_delivered');
    expect((await call('POST', fire, notification, 409)).json().code).toBe('transmission_not_open');
    const ids: string[] = [];
    for await (const item of pages(get, path, { limit: 1 })) ids.push(item.id);
    expect(ids).toEqual([second.id, draft.id]);
    const address = await call('PATCH', '/v1/customers/' + saved.id, inline(records, 'delivery'));
    expect(address.json().delivery).toEqual({ pec: 'prova@example.invalid' });
    expect((await get(url)).delivery.recipient_code).toEqual('RC00000');
  } finally { await api.app.close(); }
}, 30_000);

it('the JavaScript helpers recognize a temporary link, refuse a non-HTTPS result and stop on a cursor loop', async () => {
  const { readArtifact, pages } = await import(moduleUrl.href);
  const link = { object: 'artifact_link', url: 'https://storage.example.invalid/test.xml', expires_at: '2026-12-07T10:05:00Z' };
  expect(await readArtifact(Response.json(link))).toEqual({ url: link.url, expiresAt: link.expires_at });
  await expect(readArtifact(Response.json({ ...link, url: 'http://example.invalid/a' }))).rejects.toThrow('Unexpected artifact link');
  await expect(readArtifact(new Response('', { status: 410 }))).rejects.toThrow('HTTP 410');
  const next = ['A', 'B', 'A'];
  const loop = async () => {
    const seen = [];
    for await (const item of pages(() => ({ data: ['row'], has_more: true, next_cursor: next.shift() }), '/v1/invoices')) seen.push(item);
    return seen;
  };
  await expect(loop()).rejects.toThrow('Invalid continuation');
});

it.each(['it', 'en'])('%s docs — S.r.l. activities, advance and separate travel and coverage documents', async locale => {
  const [company, enable, ...inputs] = examples(read(locale, '../guides/srl.md'));
  const [, , customer] = examples(read(locale, 'records.md'));
  const api = harness(new MemoryKV(), { worker: handle });
  try {
    const { id } = await api.create('author', company);
    const headers = api.as('author', { 'openfatture-company': id, 'openfatture-mode': 'test', 'accept-language': locale });
    const profile = '/v1/company/profile?mode=test';
    const old = await api.call({ url: profile, headers });
    const updated = await api.call({ url: profile, method: 'PATCH', payload: enable,
      headers: { ...headers, 'if-match': String(old.headers.etag), 'content-type': 'application/merge-patch+json' } });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json().profile.tax_regime).toBe('RF01');
    const buyer = await api.call({ method: 'POST', url: '/v1/customers', headers, payload: customer });
    expect(buyer.statusCode, buyer.body).toBe(201);
    expect(inputs).toHaveLength(4);
    const checked = inputs.pop()!;
    expect(checked.customer).toBe('cus_…');
    const transport = { ...checked, customer: buyer.json().id };
    const preview = await api.call({ method: 'POST', url: '/v1/invoices/preview', headers, payload: transport });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ document_type: 'TD24', references: checked.references, totals: { document_total: '48.80' } });
    const direct = await api.call({ method: 'POST', url: '/v1/invoices', headers, payload: transport });
    expect(direct.statusCode, direct.body).toBe(422);
    expect(direct.json().errors[0].code).toBe('delivery_notes.requires_consolidation');
    const totals = ['171.00', '600.50', '120.00'];
    for (const [i, sample] of inputs.entries()) {
      expect(sample.customer).toBe('cus_…');
      const payload = { ...sample, customer: buyer.json().id };
      for (const path of ['/v1/invoices/preview', '/v1/invoices']) {
        const response = await api.call({ method: 'POST', url: path, headers, payload });
        expect(response.statusCode, response.body).toBe(path.endsWith('/preview') ? 200 : 201);
        expect(response.json()).toMatchObject({ tax_regime: ['RF01', 'RF11', 'RF18'][i], totals: { document_total: totals[i] } });
        if (i === 0) {
          expect(response.json().vat_summary).toHaveLength(2);
          expect(response.json().totals.vat).toBe('21.00');
        }
      }
    }
  } finally { await api.app.close(); }
});

it.each(['it', 'en'])('%s docs — two deliveries, exact DDT confirmations and one partial TD24 draft', async locale => {
  const inputs = examples(read(locale, 'delivery-notes.md'));
  expect(inputs).toHaveLength(3);
  const [proposal, confirmation, selection] = inputs;
  expect(proposal.details.customer).toBe('cus_…');
  const t = await deliveries();
  const saved = await t.noteAction(deliveryPath, { ...proposal, details: { ...proposal.details, customer: t.buyer } }, 201);
  expect(confirmation.expected_number).toEqual(saved.next_number);
  const issued = await t.noteAction(noteUrl(saved) + '/issue', { ...confirmation, state_sha256: saved.state_sha256 });
  expect(issued.number).toBe(confirmation.expected_number);
  expect((await t.get('/v1/invoices')).json().data).toEqual([]);
  const first = await t.dispatch(issued);
  const second = await t.ready('ORDER-2026/02', saved.details);
  for (const [i, source] of [first, second].entries()) {
    const item = selection.notes[i];
    expect(item.version).toBe(source.version);
    item.id = source.id;
    item.state_sha256 = source.state_sha256;
  }
  const preview = await t.post('/v1/delivery_billings/preview', selection);
  expect(preview.statusCode, preview.body).toBe(200);
  const result = preview.json();
  expect(result.document.totals).toMatchObject({ vat: '4.62', document_total: '25.62' });
  expect(result.notes.map((note: { lines: { remaining_after: string }[] }) => note.lines[0]!.remaining_after)).toEqual(['6.00', '0.00']);
  const confirmationResult = await t.post('/v1/delivery_billings', { ...selection,
    expected_total: result.document_total, review_sha256: result.review_sha256, documents_checked: true });
  expect(confirmationResult.statusCode, confirmationResult.body).toBe(201);
  expect((await t.get('/v1/invoices')).json().data).toMatchObject([{ id: confirmationResult.json().invoice, number: null }]);
});

it.each(['it', 'en'])('%s docs — draft the first recurring slot without a fiscal number', async locale => {
  const [proposal, run] = examples(read(locale, 'recurring-invoices.md'));
  const t = await scheduleTeam();
  const body = { ...proposal, source: t.input.source };
  const reviewed = await t.post(recurringPath + '/preview', body);
  expect(reviewed.statusCode, reviewed.body).toBe(200);
  const created = await t.post(recurringPath, { ...body, review_sha256: reviewed.json().review_sha256, terms_checked: true });
  expect(created.statusCode, created.body).toBe(201);
  const { id, state_sha256, next } = created.json();
  t.advance(1);
  const draft = await t.post(recurringPath + '/' + id + '/drafts', { ...run, state_sha256, occurrence_key: next.occurrence_key });
  expect(draft.statusCode, draft.body).toBe(200);
  const item = draft.json().history[0];
  expect((await t.get(t.doc(item.invoice))).json()).toMatchObject({ number: null, status: 'draft',
    origin_recurrence: { id, cycle: 1 }, date: '2026-12-08', payment: { due_date: '2026-12-11' } });
  expect(t.queue).toHaveLength(0);
});

it.each(['it', 'en'])('%s docs — check a service and record a draft without a sale', async locale => {
  const t = await foreignTeam();
  const [input, scenario] = examples(read(locale, 'foreign-purchases.md'));
  expect(input.purchase.original.sha256).toBe(sha256('Demo S-487\n'));
  const reviewed = await t.post(purchasePreview, input);
  expect(reviewed.statusCode, reviewed.body).toBe(200);
  const { purchase, review_sha256 } = reviewed.json();
  const saved = await t.post(purchasesPath, confirm(purchase, review_sha256));
  expect(saved.statusCode, saved.body).toBe(201);
  const record = (await t.get(selfPath + '/' + saved.json().self_invoice)).json();
  expect(record).toMatchObject({ document_type: 'TD17', supplier_amount: '49.00', tax: '10.78',
    revenue_effect: '0.00', number: null });
  const url = trials(saved.json());
  expect((await t.get(url)).json().next_attempt).toBe(scenario.attempt);
  const simulated = await t.post(url, { ...scenario, review_sha256 });
  expect(simulated.statusCode, simulated.body).toBe(201);
  expect(simulated.json()).toMatchObject({ attempt: 1, simulated: true, outcome: 'NS', test_number: 'TEST-AF/1' });
  const xml = await t.get(url + '/' + simulated.json().attempt + '/xml');
  expect(xml.statusCode).toBe(200);
  expect(simulated.json().xml).toMatchObject({ bytes: xml.rawPayload.length, sha256: sha256(xml.rawPayload) });
  expect(t.queue).toHaveLength(0);
});
