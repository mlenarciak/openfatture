import { createHash } from 'node:crypto';
import { createPresetProfile } from '@openfatture/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { assertEnvironment, buildReceipt, SDI_PRODUCTION_URL, sdiError } from '@openfatture/providers';
import { MemoryKV, type Key, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import type { SQSEvent } from 'aws-lambda';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { messageBody } from '../src/repo/outbox.js';
import { MemoryArtifacts } from '../src/artifacts.js';
import { changeDirectBinding, keys, tenantScope } from '../src/repo/index.js';
import { SdiLedger } from '../src/repo/sdi-direct.js';
import { consumeReceipt, inspectDelivery, type InboxPorts } from '../src/sdi/receipts.js';
import { validDirectXml } from '../src/sdi/schema.js';
import { dispatch, type SendPorts } from '../src/sdi/sender.js';
import type { RiceviFileResult } from '../src/sdi/soap.js';
import { collectEvidence } from './support/customer-handover.js';
import { harness, NOW, pathF, PERSON } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const vat = '12345678903';
const taxCode = 'RSSMRA85T10A562S';
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const accepted = { kind: 'response', identificativoSdI: '432123456789', dataOraRicezione: NOW.toISOString() } as const;
const transmitter = '01234567897';
const date = new Date(NOW.getTime() + 2000);
const names = { RC: 'RicevutaConsegna', MC: 'NotificaMancataConsegna', NS: 'NotificaScarto' };
const peer = '3'.repeat(64);

function envelope(operation: string, parts: { role: string; name: string; data: Buffer }[], id: string = accepted.identificativoSdI) {
  const attachments = parts.map(p => ({ role: p.role, name: p.name, sha256: hash(p.data), size: p.data.length }));
  const service = operation === 'RiceviFatture' ? 'RicezioneFatture' : 'TrasmissioneFatture';
  const identity = { service, operation, identificativoSdI: id, attachments };
  const path = ['prod', 'operator', service, operation, hash(JSON.stringify(identity))].join('/');
  const key = path + '/manifest.json';
  const manifest = { schemaVersion: 2, environment: 'prod', providerContext: 'operator', ...identity, peerSha256: peer, receivedAt: date.toISOString() };
  const store = new Map<string, Buffer>([[key, Buffer.from(JSON.stringify(manifest))]]);
  attachments.forEach((a, i) => store.set(path + '/attachments/' + a.role + '-' + a.sha256 + '.bin', parts[i]!.data));
  const ports: InboxPorts = { pins: peer, providerContext: 'operator', read: async k => store.get(k)!, verify: async () => true };
  return { key, ports, store };
}
function receipt(type: keyof typeof names, file: { name: string; data: Buffer }, digest = hash(file.data), id: string = accepted.identificativoSdI) {
  const built = buildReceipt({
    type, sdi_id: id, invoice_file_name: file.name, received_at: NOW, outcome_at: date,
    hash: digest, ...(type === 'NS' ? { errors: [sdiError('00423', 'validator')] } : {}),
  });
  return envelope(names[type], [{ role: 'file', name: built.file_name, data: Buffer.from(built.xml) }], id);
}
async function setup<K extends KeyValueStore = MemoryKV>(activate = true, database?: K, srlDocument?: object) {
  const kv = (database ?? new MemoryKV()) as K;
  const ledger = new SdiLedger(kv);
  const artifacts = new MemoryArtifacts();
  const jobs: Key[] = [];
  const archive = new Map<string, string>();
  let now = NOW;
  const t = harness(kv, { worker: handle, artifacts, directSdi: true, now: () => now,
    fiscalArchive: { exists: async () => true, read: async k => archive.get(k),
      readIncoming: async k => archive.has(k) ? Buffer.from(archive.get(k)!) : undefined, downloadUrl: async k => 'https://storage.example.invalid/' + k },
    dispatchJob: key => jobs.push(key) });
  apps.push(t.app);
  const identity = { ...pathF().profile.identity, vat_number: vat, tax_code: taxCode };
  const srl = createPresetProfile('srl');
  const company = await t.create('owner', srlDocument ? { profile: {
    ...srl, identity: { ...srl.identity, vat_number: vat, tax_code: vat },
    ordinario: { ...srl.ordinario, additional_tax_regimes: ['RF11', 'RF18'] },
  } } : pathF({ profile: { identity } }));
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
  const bind = async (action: 'activate' | 'suspend' | 'resume') => changeDirectBinding(t.repository, scope, {
    action, vat, taxCode: srlDocument ? vat : taxCode, evidenceSha256: 'a'.repeat(64),
    companyVersion: (await t.repository.company(scope))!.version, profileVersion: (await t.repository.profile(scope))!.version,
  }, NOW);
  if (activate) await bind('activate');
  const headers = t.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'live' });
  const create = async () => {
    const response = await t.call({ method: 'POST', url: '/v1/invoices', headers, payload: {
      customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: transmitter,
        address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
        delivery: { recipient_code: 'ABC1234' } },
      lines: [{ description: 'Consulenza', unit_price: '1000.00' }], ...srlDocument,
    } });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  };
  const id = await create();
  const send = (invoice = id, payload: object = { finalize: true }) => t.call({ method: 'POST', url: '/v1/invoices/' + invoice + '/send', headers, payload });
  const get = async () => (await t.call({ method: 'GET', url: '/v1/invoices/' + id, headers })).json();
  const queue = async (invoice = id) => {
    const result = await send(invoice);
    expect(result.statusCode, result.body).toBe(200);
    return jobs.at(-1)!;
  };
  const files: { name: string; data: Buffer }[] = [];
  const submit = vi.fn(async (): Promise<RiceviFileResult> => accepted);
  const ports: SendPorts = {
    transmitter, now: () => date, canonical: async k => Buffer.from((await artifacts.read(k))!),
    archive: async (ref, body) => expect(ref.sha256).toBe(hash(Buffer.from(body))),
    prepare: async (name, data) => async () => { files.push({ name, data: Buffer.from(data) }); return submit(); },
  };
  const consume = (e: ReturnType<typeof envelope>) => consumeReceipt(ledger, e.key, e.ports);
  const expireWorkingCopy = () => { artifacts.objects.clear(); now = new Date(+NOW + 401 * 86_400_000); };
  const advance = (days: number) => { now = new Date(+now + days * 86_400_000); };
  return { ...t, advance, createCompany: t.create, scope, headers, id, jobs, files, submit, ports, ledger, bind, send, get, queue, create, consume, archive, expireWorkingCopy };
}

describe('direct SdICoop production boundary, in-memory transport only', () => {
  it('creates an unsent local email with a matched PDF after MC and withdraws access on suspension', async () => {
    const t = await setup(true, undefined, { customer: {
      type: 'it_business', name: 'Cliente Esempio', vat_number: transmitter, email: 'accounts+1@example.invalid', courtesy_copy: true,
      address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
      delivery: { recipient_code: 'ABC1234' } } });
    await dispatch(t.ledger, await t.queue(), t.ports);
    expect(await t.consume(receipt('MC', t.files[0]!))).toBe('applied');
    const path = '/v1/invoices/' + t.id + '/communications';
    const post = (url: string, payload: object) => t.call({ method: 'POST', url, headers: t.headers, payload });
    const get = (url: string) => t.call({ url, headers: t.headers });
    const selection = { kind: 'courtesy', language: 'it' };
    const preview = await post(path + '/preview', selection);
    expect(preview.json()).toMatchObject({ blocked: null, content: { recipient: 'accounts+1@example.invalid' } });
    expect((await post(path + '/preview', { ...selection, kind: 'reminder' })).json().blocked).toBe('not_delivered');
    expect((await get('/v1/test_mail?kind=courtesy')).statusCode).toBe(404);
    const prepared = await post(path, { ...selection, review_token: preview.json().review_token, recipient_reviewed: true, content_reviewed: true });
    expect(prepared.statusCode, prepared.body).toBe(201);
    const row = prepared.json();
    expect(row).toMatchObject({ status: 'prepared', automatic_delivery: false, delivery_verified: false });
    const url = path + '/' + row.id + '/draft';
    const download = await get(url);
    expect(download.statusCode).toBe(200);
    expect(download.headers['cache-control']).toContain('no-store');
    const { eml, sha256, bytes, attachment_sha256 } = download.json();
    expect(hash(eml)).toBe(sha256);
    expect(Buffer.byteLength(eml)).toBe(bytes);
    expect(eml).toContain('X-Unsent: 1\r\nTo: accounts+1@example.invalid\r\n');
    expect(eml).not.toMatch(/^(?:Bcc|Cc|From|Reply-To):/mi);
    const chunks = eml.split('--Mixed-' + row.id);
    expect(chunks).toHaveLength(4);
    expect(Buffer.from(chunks[1].split('\r\n\r\n')[1], 'base64').toString().replaceAll('\r\n', '\n')).toBe(row.content.body);
    const pdf = Buffer.from(chunks[2].split('\r\n\r\n')[1], 'base64');
    expect(pdf.toString('ascii', 0, 5)).toBe('%PDF-');
    expect(hash(pdf)).toBe(attachment_sha256);
    expect((await get(path + '?kind=courtesy')).json().data).toEqual([row]);
    await t.bind('suspend');
    expect((await get(url)).statusCode).toBe(409);
    expect((await get(path + '?kind=courtesy')).json().data).toEqual([row]);
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect((await t.get()).status).toBe('not_delivered');
  });

  it('withdraws an overdue live reminder after settlement, preserving prior observations independently of SdI', async () => {
    const t = await setup(true, undefined, { customer: {
      type: 'it_business', name: 'Cliente Esempio', vat_number: transmitter, email: 'accounts@example.invalid',
      address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
      delivery: { recipient_code: 'ABC1234' } }, payment: { method: 'MP05', due_date: '2026-12-10' } });
    await dispatch(t.ledger, await t.queue(), t.ports);
    expect(await t.consume(receipt('RC', t.files[0]!))).toBe('applied');
    t.advance(4);
    const doc = '/v1/invoices/' + t.id;
    const path = doc + '/communications';
    const post = (url: string, payload: object) => t.call({ method: 'POST', url, headers: t.headers, payload });
    const get = (url: string) => t.call({ url, headers: t.headers });
    const selection = { kind: 'reminder', language: 'en' };
    const preview = await post(path + '/preview', selection);
    expect(preview.json()).toMatchObject({ blocked: null, content: { remaining: '1220.00' } });
    const prepared = await post(path, { ...selection, review_token: preview.json().review_token, recipient_reviewed: true, content_reviewed: true });
    expect(prepared.statusCode, prepared.body).toBe(201);
    const row = prepared.json();
    const url = path + '/' + row.id + '/draft';
    const response = await get(url);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ attachment_sha256: null, livemode: true });
    const balance = (await get('/v1/open_items/' + t.id)).json();
    expect((await post(doc + '/payments', { action: 'record', method: 'transfer', amount: balance.remaining, reference: 'one',
      balance_token: balance.balance_token, date: '2026-12-11' })).statusCode).toBe(201);
    expect((await get(url)).statusCode).toBe(409);
    const notice = await post(path + '/' + row.id + '/observations', { status: 'cancelled', observed_on: '2026-12-11',
      version: 1, evidence_reviewed: true, evidence_sha256: null });
    expect(notice.statusCode, notice.body).toBe(201);
    expect(notice.json()).toMatchObject({ status: 'cancelled', delivery_verified: false });
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect((await t.get()).status).toBe('delivered');
  });

  const margin = { operation_regime: 'RF11', lines: [
    { description: 'Quota viaggio', unit_price: '600.50', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter' } },
  ] };
  it.each([
    ['RF01', 'TD02', { document_type: 'TD02' }, '1220.00', '<Imposta>220.00</Imposta>'],
    ['RF11', 'TD01', margin, '600.50', '<Natura>N5</Natura>'],
    ['RF18', 'TD01', { operation_regime: 'RF18', altri_dati_gestionali: [{ type: 'NB1' }], lines: [
      { description: 'Copertura', unit_price: '120.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10' } },
    ] }, '120.00', '<TipoDato>NB1</TipoDato>'],
  ] as const)('checks the %s S.r.l. document before and after direct XML preparation', async (regime, type, body, total, xml) => {
    const t = await setup(true, undefined, body);
    expect(await t.get()).toMatchObject({ tax_regime: regime, document_type: type, totals: { document_total: total } });
    const job = await t.queue();
    await dispatch(t.ledger, job, t.ports);
    expect(t.submit).toHaveBeenCalledTimes(1);
    const file = t.files[0]!;
    const out = file.data.toString();
    expect(out).toContain('<RegimeFiscale>' + regime + '</RegimeFiscale>');
    expect(out).toContain('<TipoDocumento>' + type + '</TipoDocumento>');
    expect(out).toContain('<CodiceFiscale>' + vat + '</CodiceFiscale>');
    expect(out).toContain('<IscrizioneREA>');
    expect(out).toContain(xml);
    expect(await t.consume(receipt('RC', file))).toBe('applied');
    expect(await t.get()).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued' });
  });

  it('submits a correction with the original number, date and activity in a distinct prepared file', async () => {
    const t = await setup(true, undefined, margin);
    await dispatch(t.ledger, await t.queue(), t.ports);
    expect(await t.consume(receipt('RC', t.files[0]!))).toBe('applied');
    const original = await t.get();
    const response = await t.call({ method: 'POST', url: '/v1/invoices/' + t.id + '/credit_note', headers: t.headers, payload: { client_reference_id: 'adj-1' } });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ origin_invoice: t.id, related_document: { sdi_id: accepted.identificativoSdI } });
    const newId = '432123456788';
    t.submit.mockResolvedValueOnce({ ...accepted, identificativoSdI: newId });
    const job = await t.queue(response.json().id);
    await Promise.all([dispatch(t.ledger, job, t.ports), dispatch(t.ledger, job, t.ports)]);
    expect(t.submit).toHaveBeenCalledTimes(2);
    const file = t.files[1]!;
    expect(file.name).not.toBe(t.files[0]!.name);
    const xml = file.data.toString();
    expect(xml).toContain('<TipoDocumento>TD04</TipoDocumento>');
    expect(xml).toContain('<RegimeFiscale>RF11</RegimeFiscale>');
    expect(xml).toContain('<IdDocumento>' + original.number + '</IdDocumento>');
    expect(await t.consume(receipt('MC', file, hash(file.data), newId))).toBe('applied');
    expect((await t.call({ url: '/v1/invoices/' + response.json().id, headers: t.headers })).json()).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued' });
    expect((await t.get()).version).toBe(original.version);
  });

  it('stops at the direct sender when a queued activity was revoked after finalization', async () => {
    const t = await setup(true, undefined, margin);
    const job = await t.queue();
    const response = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers, payload: { ordinario: { additional_tax_regimes: ['RF18'] } } });
    expect(response.statusCode, response.body).toBe(200);
    await dispatch(t.ledger, job, t.ports);
    expect(t.submit).not.toHaveBeenCalled();
    expect(await t.get()).toMatchObject({ status: 'transmission_failed' });
  });

  it('only allows the exact service in enabled production live mode', () => {
    const options = { host: SDI_PRODUCTION_URL, flags: { sdi_direct: true }, mode: 'live', stage: 'prod' } as const;
    expect(assertEnvironment(options)).toBe('sdi_production');
    for (const change of [{ stage: 'dev' }, { mode: 'test' }, { flags: {} }, { host: SDI_PRODUCTION_URL + '?redirect' }] as const) {
      expect(() => assertEnvironment({ ...options, ...change })).toThrow();
    }
  });

  it.each(['RC', 'MC', 'NS'] as const)('plans only a confirmed fiscal original after %s, leaving the working file alone', async type => {
    const t = await setup();
    const get = (url: string) => t.call({ url, headers: t.headers });
    const { policy_token } = (await get('/v1/preservation')).json();
    const policy = await t.call({ method: 'POST', url: '/v1/preservation/policies', headers: t.headers, payload: {
      policy_token, provider: 'external', direction: 'both', coverage_from: '2026-01-01', coverage_through: null, backfill_from: null,
      provider_reference: 'example', agreement_sha256: '5'.repeat(64), responsibility_reviewed: true,
    } });
    expect(policy.statusCode, policy.body).toBe(201);
    const path = '/v1/preservation/items/' + t.id + '/handoff';
    await dispatch(t.ledger, await t.queue(), t.ports);
    expect((await get(path)).statusCode).toBe(409);
    const file = t.files[0]!;
    expect(await t.consume(receipt(type, file))).toBe('applied');
    const before = await t.get();
    const result = await get(path);
    expect(result.statusCode, result.body).toBe(type === 'NS' ? 409 : 200);
    if (type !== 'NS') {
      expect(result.json()).toMatchObject({
        direction: 'issued', livemode: true, preservation_verified: false, next_action: 'prepare_external', original_sha256: hash(file.data),
        transfer: { file_name: file.name, sdi_id: accepted.identificativoSdI, bytes: file.data.length, response: 'artifact_link',
          download_path: '/v1/invoices/' + t.id + '/transmissions/1/files/invoice' },
      });
      expect((await get(result.json().transfer.download_path)).json()).toMatchObject({ artifact: 'fiscal_original', sha256: hash(file.data) });
    }
    expect(await t.get()).toEqual(before);
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it.each(['RC', 'MC', 'NS'] as const)('hands over the exact %s pair without issuing the working XML', async type => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const file = t.files[0]!;
    const event = receipt(type, file);
    expect(await t.consume(event)).toBe('applied');
    const before = await t.get();
    const raw = [...event.store.entries()].find(([name]) => name.endsWith('.bin'))![1];
    const parts = [file.data, raw];
    const saved = await collectEvidence(t, t.scope, parts);
    expect(saved?.storage).toHaveLength(2);
    expect(saved?.storage[0]).toContain('/' + (type === 'NS' ? 'rejected' : 'issued') + '/' + t.scope.company + '/');
    expect(saved?.storage[1]).toContain('/receipts/' + t.scope.company + '/');
    if (type !== 'RC') expect(saved?.result.status).toBe('needs_review');
    if (type === 'RC') for (const scenario of ['changed', 'denied', 'unavailable', 'other_origin', 'other_owner', 'installation'] as const) {
      await collectEvidence(t, t.scope, parts, scenario);
    }
    expect(await t.get()).toEqual(before);
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it.each(['RC', 'MC', 'NS'] as const)('queues, submits and reconciles %s exactly once', async type => {
    const t = await setup();
    const key = await t.queue();
    await Promise.all([dispatch(t.ledger, key, t.ports), dispatch(t.ledger, key, t.ports)]);
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.get()).toMatchObject({ status: 'submitted', sdi: { sdi_id: accepted.identificativoSdI, operator_alarm: false, adapter: 'sdi-direct' } });
    const file = t.files[0]!;
    expect(file.data.toString()).toContain('<IdCodice>' + transmitter + '</IdCodice>');
    expect(file.name).toMatch(/^IT01234567897_[0-9A-Z]{5}\.xml$/);
    const delivery = receipt(type, file);
    expect(await t.consume(delivery)).toBe('applied');
    expect(await t.consume(delivery)).toBe('duplicate');
    expect(await t.get()).toMatchObject({ status: { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' }[type], sdi: { operator_alarm: false } });
    if (type === 'NS') expect((await t.get()).sdi.errors[0].code).toBe('00423');
    expect(t.kv.snapshot().filter(item => item.type === 'sdi_notification.received')).toHaveLength(1);
    const url = '/v1/invoices/' + t.id + '/transmissions/1/files/';
    const evidence = await t.call({ method: 'GET', url: url + 'receipt', headers: t.headers });
    expect(evidence.statusCode).toBe(200);
    expect(evidence.headers['cache-control']).toContain('no-store');
    expect(evidence.json().url).toContain('/receipts/' + t.scope.company + '/');
    const timeline = await t.call({ method: 'GET', url: '/v1/invoices/' + t.id + '/transmissions', headers: t.headers });
    const details = timeline.json().data[0].evidence;
    const digest = evidence.json().sha256;
    const raw = [...delivery.store.entries()].find(([name]) => name.endsWith(digest + '.bin'))![1];
    expect(details).toEqual({
      dispatch_started_at: date.toISOString(), provider_accepted_at: null, sdi_acknowledged_at: date.toISOString(),
      outcome_observed_at: date.toISOString(),
      files: {
        invoice: { artifact: type === 'NS' ? 'rejected' : 'fiscal_original', file_name: file.name, sha256: hash(file.data), bytes: file.data.length },
        receipt: { artifact: 'receipt', file_name: evidence.json().file_name, sha256: hash(raw), bytes: raw.length },
      },
    });
    expect(timeline.body).not.toContain('storage.example.invalid');
    expect(timeline.body).not.toContain('/attachments/');
    expect(timeline.body).not.toContain('prepared/');
    const exact = (await t.call({ method: 'GET', url: url + 'invoice', headers: t.headers })).json();
    expect(exact).toMatchObject({ sha256: hash(file.data), artifact: type === 'NS' ? 'rejected' : 'fiscal_original' });
    expect((await t.call({ method: 'GET', url: url.replace('/1/', '/2/') + 'invoice', headers: t.headers })).statusCode).toBe(404);
    await dispatch(t.ledger, key, t.ports);
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it.each(['RC', 'MC', 'NS'] as const)('downloads while pending and uses only the reconciled %s file after working copy expiry', async type => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const getPdf = () => t.call({ method: 'GET', url: '/v1/invoices/' + t.id + '/pdf', headers: t.headers });
    const first = await getPdf();
    expect(first.headers['content-type']).toBe('application/pdf');
    expect(await t.get()).toMatchObject({ status: 'submitted', sdi: { attempts: 1 }, artifacts: { canonical: { downloaded_at: null } } });
    const file = t.files[0]!;
    expect(await t.consume(receipt(type, file))).toBe('applied');
    const before = await getPdf();
    expect(before.statusCode).toBe(200);
    expect(before.rawPayload.equals(first.rawPayload)).toBe(false);
    t.expireWorkingCopy();
    const prefix = 'sdi/' + (type === 'NS' ? 'rejected' : 'issued') + '/' + t.scope.company + '/';
    const key = prefix + hash(file.data) + '.xml';
    t.archive.set(key, '<different/>');
    expect((await getPdf()).statusCode).toBe(500);
    t.archive.set(key, file.data.toString());
    const after = await getPdf();
    expect(after.statusCode).toBe(200);
    expect(after.rawPayload.equals(before.rawPayload)).toBe(true);
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('refuses unbound identities, locks verified identifiers and rechecks suspension at handoff', async () => {
    const t = await setup(false);
    expect((await t.send()).json().code).toBe('live_mode_not_activated');
    expect((await t.get()).status).toBe('draft');
    await t.bind('activate');
    const changed = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers, payload: { identity: { vat_number: transmitter } } });
    expect(changed.statusCode).toBe(422);
    const key = await t.queue();
    await t.bind('suspend');
    await dispatch(t.ledger, key, t.ports);
    expect(t.submit).not.toHaveBeenCalled();
    expect(await t.get()).toMatchObject({ status: 'transmission_failed', sdi: { operator_alarm: true } });
  });

  it('never retries a lost reply and accepts a matching later signed outcome', async () => {
    const t = await setup();
    const key = await t.queue();
    t.submit.mockRejectedValueOnce(new Error('timeout'));
    await dispatch(t.ledger, key, t.ports);
    await dispatch(t.ledger, key, t.ports);
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.get()).toMatchObject({ status: 'submitting', sdi: { phase: 'reconciling', operator_alarm: true } });
    expect((await t.send()).statusCode).toBe(409);
    const list = async () => (await t.call({ method: 'GET', url: '/v1/invoices/' + t.id + '/transmissions', headers: t.headers })).json().data[0];
    expect((await list()).evidence).toMatchObject({ dispatch_started_at: date.toISOString(), sdi_acknowledged_at: null,
      outcome_observed_at: null, files: null });
    await t.consume(receipt('RC', t.files[0]!));
    expect((await list()).evidence).toMatchObject({ sdi_acknowledged_at: null, outcome_observed_at: date.toISOString(),
      files: { receipt: { artifact: 'receipt' }, invoice: { artifact: 'fiscal_original' } } });
    expect(await t.get()).toMatchObject({ status: 'delivered', sdi: { operator_alarm: false } });
  });

  it('allows the callback to win the HTTP race and quarantines inconsistencies', async () => {
    const t = await setup();
    t.submit.mockImplementationOnce(async () => {
      await t.consume(receipt('RC', t.files[0]!));
      return accepted;
    });
    await dispatch(t.ledger, await t.queue(), t.ports);
    const file = t.files[0]!;
    const prior = (await t.call({ method: 'GET', url: '/v1/invoices/' + t.id + '/transmissions', headers: t.headers })).json();
    expect(prior.data[0].evidence).toMatchObject({ sdi_acknowledged_at: null, outcome_observed_at: date.toISOString() });
    await expect(t.consume(receipt('NS', file))).rejects.toThrow('Conflicting');
    await expect(t.consume(receipt('RC', file, 'f'.repeat(64)))).rejects.toThrow('Unmatched');
    await expect(t.consume(receipt('RC', file, undefined, '123'))).rejects.toThrow('ID changed');
    expect((await t.get()).status).toBe('delivered');
    expect((await t.call({ method: 'GET', url: '/v1/invoices/' + t.id + '/transmissions', headers: t.headers })).json()).toEqual(prior);
  });

  it('rejects invalid signatures, peer IDs, swapped manifest bytes and TEST paths before mutation', async () => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const { ports, key, store } = receipt('RC', t.files[0]!);
    await expect(inspectDelivery(key, { ...ports, verify: async () => false })).rejects.toThrow('Unverified receipt');
    await expect(inspectDelivery(key, { ...ports, pins: 'b'.repeat(64) })).rejects.toThrow('Untrusted');
    await expect(inspectDelivery(key.replace('prod/', 'test/'), ports)).rejects.toThrow('path');
    store.set([...store.keys()][1]!, Buffer.from('altered'));
    await expect(inspectDelivery(key, ports)).rejects.toThrow('integrity');
    expect((await t.get()).status).toBe('submitted');
  });
});

describe('production isolation and duplicate controls', () => {
  it('delegates live queue keys without granting the sandbox worker a lookup or a late dispatch', async () => {
    const t = await setup();
    const key = await t.queue();
    const lookup = vi.spyOn(t.ledger.jobs, 'job').mockRejectedValue(new Error('Sandbox must not read live records'));
    const liveDispatch = vi.fn(async (_key: Key) => {});
    const worker = new ProviderWorker({ jobs: t.ledger.jobs, artifacts: memoryWorkerArtifacts(new MemoryArtifacts()), liveDispatch, log: () => {} });
    const batch = { Records: [{ messageId: 'delegation', body: messageBody('job', key) }] } as SQSEvent;
    const retry = { batchItemFailures: [{ itemIdentifier: 'delegation' }] };
    expect(await worker.handle(batch, () => 41000)).toEqual(retry);
    expect(liveDispatch).not.toHaveBeenCalled();
    liveDispatch.mockRejectedValueOnce(new Error('Sender invocation failed'));
    expect(await worker.handle(batch)).toEqual(retry);
    expect(await worker.handle(batch)).toEqual({ batchItemFailures: [] });
    expect(liveDispatch).toHaveBeenLastCalledWith(key);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses a synthetic tax code even when a live VAT was supplied', async () => {
    const t = await setup(false);
    const buyer = await t.createCompany('buyer', pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: transmitter } } }));
    const scope = tenantScope({ account: buyer.account, company: buyer.id, mode: 'live' });
    await expect(changeDirectBinding(t.repository, scope, { action: 'activate', vat: transmitter, taxCode: PERSON.tax_code,
      companyVersion: 1, profileVersion: 1, evidenceSha256: 'e'.repeat(64) }, NOW)).rejects.toThrow('reviewed live identity');
    expect(await t.repository.directBinding(scope)).toBeUndefined();
  });

  it('applies the January cutover at Rome midnight and uses the original ingress time during redrive', async () => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const original = t.files[0]!;
    const before = new Date('2027-01-10T22:59:59.999Z');
    const after = new Date('2027-01-10T23:00:00.000Z');
    const data = Buffer.from(original.data.toString().replace(/<RegimeFiscale>RF\d{2}<\/RegimeFiscale>/, '<RegimeFiscale>RF21</RegimeFiscale>'));
    expect(data.equals(original.data)).toBe(false);
    expect(await validDirectXml(original.data, before, 'outgoing')).toBe(true);
    expect(await validDirectXml(original.data, after, 'outgoing')).toBe(true);
    expect(await validDirectXml(data, before, 'outgoing')).toBe(false);
    expect(await validDirectXml(data, after, 'outgoing')).toBe(true);
    const metadata = Buffer.from('<m:FileMetadati xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" versione="1.0">' +
      '<IdentificativoSdI>' + accepted.identificativoSdI + '</IdentificativoSdI><NomeFile>' + original.name + '</NomeFile><Hash>' + hash(data) +
      '</Hash><CodiceDestinatario>AB123CD</CodiceDestinatario><Formato>FPR12</Formato><TentativiInvio>1</TentativiInvio><MessageId>123456789</MessageId></m:FileMetadati>');
    const incoming = envelope('RiceviFatture', [{ role: 'file', name: original.name, data },
      { role: 'metadata', name: original.name.slice(0, -4) + '_MT_001.xml', data: metadata }]);
    const manifest = JSON.parse(incoming.store.get(incoming.key)!.toString());
    const redrive = (received: Date) => {
      incoming.store.set(incoming.key, Buffer.from(JSON.stringify({ ...manifest, receivedAt: received.toISOString() })));
      return inspectDelivery(incoming.key, { ...incoming.ports, recipientCode: 'AB123CD' }, new Date('2027-01-15T00:00:00Z'));
    };
    await expect(redrive(before)).rejects.toThrow('Invalid incoming XML');
    await expect(redrive(after)).resolves.toMatchObject({ kind: 'incoming', invoice: { receivedAt: after.toISOString() } });
  });

  it('preserves the separate receive and send limits and holds files outside the reviewed calendar', async () => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const { data } = t.files[0]!;
    const padded = Buffer.concat([data, Buffer.alloc(5 * 1024 * 1024 - data.length, 32)]);
    expect(await validDirectXml(padded, date, 'incoming')).toBe(true);
    expect(await validDirectXml(padded, date, 'outgoing')).toBe(false);
    expect(await validDirectXml(Buffer.concat([padded, Buffer.from(' ')]), date, 'incoming')).toBe(false);
    expect(await validDirectXml(data, new Date('2026-05-14T12:00:00Z'), 'outgoing')).toBe(false);
  });

  it('routes only by verified buyer VAT and channel, with scoped access after a replay', async () => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const original = t.files[0]!;
    const invoice = { name: original.name, data: original.data, role: 'file' };
    const metadata = Buffer.from('<m:FileMetadati xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" versione="1.0">' +
      '<IdentificativoSdI>' + accepted.identificativoSdI + '</IdentificativoSdI><NomeFile>' + original.name + '</NomeFile><Hash>' + hash(original.data) +
      '</Hash><CodiceDestinatario>AB123CD</CodiceDestinatario><Formato>FPR12</Formato><TentativiInvio>1</TentativiInvio><MessageId>123456789</MessageId></m:FileMetadati>');
    const delivery = envelope('RiceviFatture', [invoice, { role: 'metadata', name: invoice.name.slice(0, -4) + '_MT_001.xml', data: metadata }]);
    await expect(t.consume(delivery)).rejects.toThrow('Unverified channel code');
    const routed = { ...delivery, ports: { ...delivery.ports, recipientCode: 'AB123CD' } };
    await expect(t.consume(routed)).rejects.toThrow('Unclaimed recipient');
    const buyer = await t.createCompany('buyer', pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: transmitter, tax_code: taxCode } } }));
    const scope = tenantScope({ account: buyer.account, company: buyer.id, mode: 'live' });
    await changeDirectBinding(t.repository, scope, { action: 'activate', vat: transmitter, taxCode,
      companyVersion: 1, profileVersion: 1, evidenceSha256: 'b'.repeat(64) }, NOW);
    // A verified buyer cannot make a delivery for a different B2B channel routable.
    const otherChannel = { ...delivery, ports: { ...delivery.ports, recipientCode: 'XY987ZT' } };
    await expect(t.consume(otherChannel)).rejects.toThrow('Unverified channel code');
    expect(await t.consume(routed)).toBe('received');
    expect(await t.consume(routed)).toBe('duplicate');
    const list = (headers: Record<string, string>) => t.call({ method: 'GET', url: '/v1/received_invoices', headers });
    expect((await list(t.headers)).json().data).toEqual([]);
    const auth = { 'openfatture-company': buyer.id, 'openfatture-mode': 'live' };
    const restricted = await list(t.as(t.key({ account: scope.account, company: scope.company }, 'live', ['invoices:read']), auth));
    expect(restricted.statusCode).toBe(403);
    const allowed = await list(t.as(t.key({ account: scope.account, company: scope.company }, 'live', ['received_invoices:read']), auth));
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json().data).toHaveLength(1);
    expect(allowed.json().data[0]).toMatchObject({ sdi_id: accepted.identificativoSdI, sha256: hash(invoice.data), file_name: invoice.name });
    expect(allowed.body).not.toContain('attachments/');
    const url = '/v1/received_invoices/' + allowed.json().data[0].id + '/xml';
    expect((await t.call({ method: 'GET', url, headers: t.headers })).statusCode).toBe(404);
    const result = await t.call({ method: 'GET', url, headers: t.as('buyer', auth) });
    expect(result.statusCode).toBe(200);
    expect(result.json().url).toContain('/received/' + scope.company + '/' + hash(invoice.data));
    expect((await list(t.as('buyer', { ...auth, 'openfatture-mode': 'test' }))).statusCode).toBe(403);
    expect(t.kv.snapshot().filter(item => item.type === 'received_invoice.created')).toHaveLength(1);
    const usage = await t.call({ method: 'GET', url: '/v1/usage?period=' + allowed.json().data[0].received_at.slice(0, 7), headers: t.as('buyer', auth) });
    expect(usage.json()).toMatchObject({ page_units: 1, data: [{ units: 1, chargeable: false, installation: null, kind: 'inbound_received', resource: allowed.json().data[0].id }] });
    const monthly = await t.call({ method: 'GET', url: '/v1/usage/summary?period=' + allowed.json().data[0].received_at.slice(0, 7), headers: t.as('buyer', auth) });
    expect(monthly.json()).toMatchObject({ chargeable: false, livemode: true, totals: { records: 1, units: 1, inbound_received: 1, direct: 1 } });
    const incompatible = envelope('RiceviFatture', [invoice, { role: 'metadata', name: invoice.name.slice(0, -4) + '_MT_001.xml',
      data: Buffer.from(metadata.toString().replace('123456789</MessageId>', '123456788</MessageId>')) }]);
    await expect(t.consume({ ...incompatible, ports: { ...incompatible.ports, recipientCode: 'AB123CD' } })).rejects.toThrow('Conflicting receipt');
    const doc = url.slice(0, -4);
    const headers = t.as('buyer', auth);
    const lookup = (payload: object, actor = headers) => t.call({ method: 'POST', url: '/v1/purchase_inbox/search', headers: actor, payload });
    expect(allowed.body).not.toContain('lookup');
    // No archive data is available yet. The already-verified incoming XML supplied the search fields.
    const found = await lookup({ sdi_id: accepted.identificativoSdI });
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json()).toMatchObject({ company: scope.company, livemode: true, page: { pending: 1, files_examined: 1 },
      data: [{ received_invoice: allowed.json().data[0].id, supplier: { vat_number: expect.any(String) },
        documents: [{ body_index: 1, state: 'pending', number: expect.any(String) }] }] });
    expect(found.body).not.toMatch(/sdi\/|attachments\/|tax_code|content_base64|buyer_vat_number/);
    expect((await lookup({ sdi_id: accepted.identificativoSdI }, t.headers)).json().data ?? []).toEqual([]);
    const read = (part = '') => t.call({ method: 'GET', url: doc + part, headers });
    expect((await read()).json().issues).toEqual(expect.arrayContaining(['missing_original', 'missing_metadata']));
    t.archive.set('sdi/received/' + scope.company + '/' + hash(invoice.data) + '.xml', invoice.data.toString());
    t.archive.set('sdi/metadata/' + scope.company + '/' + hash(metadata) + '.xml', metadata.toString());
    const handover = await collectEvidence(t, scope, [invoice.data, metadata]);
    expect(handover?.paths.slice(-2)).toEqual([url, doc + '/files/metadata']);
    expect(handover?.storage).toHaveLength(1);
    expect(handover?.result.status).toBe('needs_review');
    const report = await read();
    expect(report.statusCode, report.body).toBe(200);
    expect(report.json()).toMatchObject({ buyer_matches: true, source: 'sdicoop', issues: [], documents: [{ eligible: true, index: 1 }] });
    expect((await read('/files/metadata')).json().content_base64).toBe(metadata.toString('base64'));
    expect((await t.call({ method: 'GET', url: doc + '/files/metadata', headers: t.headers })).statusCode).toBe(404);
    const key = keys.entity(scope, 'RIN', report.json().id);
    const prior = await t.repository.read(scope, key);
    const approve = () => t.call({ method: 'POST', url: doc + '/reviews', headers, payload: {
      action: 'approve', sha256: hash(invoice.data), version: 0, body_index: 1, expected_amount: report.json().documents[0].payable,
    } });
    const approved = await approve();
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await approve()).json()).toEqual(approved.json());
    const normalized = await lookup({ supplier: report.json().supplier.vat_number, number: report.json().documents[0].number });
    expect(normalized.json().data).toMatchObject([{ documents: [{ purchase: approved.json().purchase, state: 'approved' }] }]);
    expect(await t.repository.read(scope, key)).toEqual(prior);
    expect(t.kv.snapshot().filter(item => item.type === 'purchase.created')).toHaveLength(1);
    expect(await t.consume(routed)).toBe('duplicate');
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('requires an active binding and blocks a hand-exported file before queuing', async () => {
    const t = await setup();
    const url = '/v1/invoices/' + t.id;
    const finalize = await t.call({ method: 'POST', url: url + '/finalize', headers: t.headers });
    expect(finalize.statusCode, finalize.body).toBe(200);
    const xml = await t.call({ method: 'GET', url: url + '/xml', headers: t.headers });
    expect(xml.statusCode, xml.body).toBe(200);
    expect((await t.send()).json().code).toBe('invoice_exported');
    expect(t.jobs).toHaveLength(0);
    await t.kv.delete(keys.vatClaim(vat));
    expect((await t.send()).json().code).toBe('live_transmission_unavailable');
  });

  it('does not send altered bytes, and never accepts a test scenario on a production job', async () => {
    const t = await setup();
    const invalid = await t.send(t.id, { finalize: true, test_scenario: { outcome: 'delivered' } });
    expect(invalid.statusCode).toBeGreaterThanOrEqual(400);
    expect(t.jobs).toHaveLength(0);
    await dispatch(t.ledger, await t.queue(), { ...t.ports, canonical: async () => Buffer.from('tampered') });
    expect(t.submit).not.toHaveBeenCalled();
    expect((await t.get()).sdi.operator_alarm).toBe(true);
  });

  it('treats a definite EI refusal as a failed attempt and re-allocates a filename after a collision', async () => {
    const t = await setup();
    t.submit.mockResolvedValueOnce({ ...accepted, identificativoSdI: '0', errore: 'EI02' });
    await dispatch(t.ledger, await t.queue(), { ...t.ports, progressive: () => 'AAAAA' });
    expect((await t.get()).status).toBe('transmission_failed');
    const seq = ['AAAAA', 'BBBBB'];
    await dispatch(t.ledger, await t.queue(), { ...t.ports, progressive: () => seq.shift()! });
    expect(t.submit).toHaveBeenCalledTimes(2);
    expect(t.files[1]!.name).toMatch(/_BBBBB\.xml$/);
    expect((await t.get()).status).toBe('submitted');
  });

  it('prohibits claiming a single IdSdI on two different files', async () => {
    const t = await setup();
    await dispatch(t.ledger, await t.queue(), t.ports);
    const second = await t.create();
    const job = await t.queue(second);
    await expect(dispatch(t.ledger, job, t.ports)).rejects.toThrow('correlation conflict');
    await dispatch(t.ledger, job, t.ports);
    expect(t.submit).toHaveBeenCalledTimes(2);
    expect((await t.ledger.jobs.invoice(t.scope, second))!.sdi?.operator_alarm).toBe(true);
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the real DynamoDB adapter and reconciles a duplicate callback with one submission', async () => {
  const local = await createLocalLedger(endpoint!);
  try {
    const t = await setup(true, new DynamoKV({ table: local.table, client: local.client }));
    const key = await t.queue();
    await Promise.all([dispatch(t.ledger, key, t.ports), dispatch(t.ledger, key, t.ports)]);
    expect(t.submit).toHaveBeenCalledTimes(1);
    const delivery = receipt('RC', t.files[0]!);
    expect(await t.consume(delivery)).toBe('applied');
    expect(await t.consume(delivery)).toBe('duplicate');
    expect((await t.get()).status).toBe('delivered');
    expect((await t.ledger.jobs.attempt(t.scope, t.id, 1))!.attempt.notifications).toHaveLength(1);
  } finally { await local.drop(); }
}, 30000);

/** Exercise the real transport boundary with a synthetic signed receipt and no network. */
async function reviewLostReply(store?: KeyValueStore) {
  const t = await setup(true, store);
  const job = await t.queue();
  t.submit.mockRejectedValueOnce(new Error('timeout after handoff'));
  await dispatch(t.ledger, job, t.ports);
  const path = '/v1/transmission_exceptions';
  const get = (url: string) => t.call({ method: 'GET', url, headers: t.headers });
  const result = await get(path);
  expect(result.statusCode, result.body).toBe(200);
  const current = result.json().data[0];
  expect(current).toMatchObject({ invoice: t.id, reason: 'unknown_outcome', operator_alarm: true, livemode: true, state: 'open' });
  const detail = path + '/' + current.id;
  const acknowledge = () => t.call({ method: 'POST', url: detail + '/acknowledge', headers: t.headers,
    payload: { invoice_version: current.invoice_version, attempt_version: current.attempt_version } });
  const claimed = await acknowledge();
  expect(claimed.statusCode, claimed.body).toBe(200);
  expect((await get(detail)).json()).toMatchObject({ state: 'acknowledged', operator_alarm: true, receipt_link_available: false });
  expect((await t.send()).statusCode).toBe(409);
  expect(t.submit).toHaveBeenCalledTimes(1);
  const delivery = receipt('RC', t.files[0]!);
  expect(await t.consume(delivery)).toBe('applied');
  expect(await t.consume(delivery)).toBe('duplicate');
  expect((await get(detail)).json()).toMatchObject({ state: 'clear', invoice_status: 'delivered', receipt_link_available: true,
    reason: null, operator_alarm: false, acknowledgment: { reason: 'unknown_outcome' } });
  expect((await get(path)).json().data).toEqual([]);
  expect((await acknowledge()).statusCode).toBe(409);
  const events = (await get('/v1/events?type=invoice.delivered')).json().data;
  expect(events).toHaveLength(1);
  expect(events[0].data).toMatchObject({ id: t.id, attempt: 1, revision: 1 });
  expect(t.submit).toHaveBeenCalledTimes(1);
}
it('tracks an unknown outcome independently and clears only on matched receipt', () => reviewLostReply());
it.runIf(endpoint)('fences follow-up against live receipt recovery on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await reviewLostReply(new DynamoKV({ table: local.table, client: local.client })); }
  finally { await local.drop(); }
}, 30_000);

it('reports separate customer contact after a direct MC and never resends, including a duplicate archived receipt', async () => {
  const t = await setup();
  await dispatch(t.ledger, await t.queue(), t.ports);
  const delivery = receipt('MC', t.files[0]!);
  expect(await t.consume(delivery)).toBe('applied');
  const source = await t.get();
  const url = '/v1/invoices/' + t.id + '/transmissions/1/customer_notices';
  const get = (url: string) => t.call({ url, headers: t.headers });
  const result = await get(url);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({ status: 'needed', livemode: true, invoice: t.id, available_at: '2026-12-07',
    sdi_id: accepted.identificativoSdI, version: 0, review_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const page = '/v1/transmission_exceptions/summary';
  expect((await get(page)).json().page.customer_notice).toBe(1);
  const post = (evidence_sha256: string) => t.call({ method: 'POST', headers: t.headers, url, payload: {
    availability_explained: true, action: 'record', notified_on: result.json().available_at, method: 'pec', reason: null,
    review_sha256: result.json().review_sha256, evidence_sha256, version: 0, previous_sha256: null,
  } });
  expect((await post(hash(t.files[0]!.data))).statusCode).toBe(422);
  const transmissions = (await get('/v1/invoices/' + t.id + '/transmissions')).json().data;
  expect((await post(transmissions[0].evidence.files.receipt.sha256)).statusCode).toBe(422);
  const saved = await post(hash('synthetic contact evidence'));
  expect(saved.statusCode, saved.body).toBe(201);
  expect(await t.consume(delivery)).toBe('duplicate');
  expect((await get(url)).json()).toMatchObject({ status: 'reported', data: [saved.json()] });
  expect((await get(page)).json().page.customer_notice).toBe(0);
  expect(await t.get()).toEqual(source);
  expect(t.submit).toHaveBeenCalledTimes(1);
  expect((await t.send()).statusCode).not.toBe(200);
});
