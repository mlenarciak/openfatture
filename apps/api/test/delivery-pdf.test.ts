import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { WorkerRequest } from '@openfatture/fatturapa-worker/contract';
import { pdfKey, type ArtifactStore } from '../src/artifacts.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { deliveries, discard, shipped, url } from './support/delivery-notes.js';

it('pins the printed revision and sends the worker only transport data within the company, mode and grant', async () => {
  const calls: WorkerRequest[] = [];
  const t = await deliveries(undefined, async input => {
    if (input.op === 'delivery_pdf') calls.push(input);
    return handle(input);
  });
  const doc = await t.register('DELIVERY-001');
  const path = url(doc) + '/pdf';
  const other = await t.create('owner');
  expect((await t.get(path, t.as('owner', 'test', other.id))).statusCode).toBe(404);
  expect((await t.get(path, t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.get(path, t.keyFor('quotes:read', 'invoices:read'))).statusCode).toBe(403);
  expect((await t.call({ method: 'HEAD', url: path, headers: t.as() })).statusCode).toBe(404);
  expect((await t.get(path + '?version=01')).statusCode).toBe(400);
  expect((await t.get(path + '?version=2')).statusCode).toBe(412);
  expect(calls).toHaveLength(0);
  const grant = t.keyFor('delivery_notes:read');
  const first = await t.get(path + '?version=1', grant);
  expect(first.statusCode).toBe(200);
  expect(first.headers).toMatchObject({
    'content-type': 'application/pdf', 'cache-control': 'private, no-store', 'openfatture-artifact': 'delivery_note',
    'content-disposition': 'attachment; filename="TEST-DDT-' + doc.id.slice(-8) + '-v1.pdf"',
  });
  expect(first.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  expect(await t.current(doc)).toEqual(doc);
  const issued = await t.number(doc);
  expect((await t.get(path + '?version=1')).statusCode).toBe(412);
  const get = (lang: string) => t.call({ url: path, headers: { ...grant, 'accept-language': lang } });
  const copy = await get('it');
  expect(copy.headers).toMatchObject({ 'content-language': 'it',
    'content-disposition': 'attachment; filename="TEST-OF-DDT-2026-000001-v2.pdf"' });
  expect(copy.rawPayload.equals(first.rawPayload)).toBe(false);
  expect((await get('en')).rawPayload.equals(copy.rawPayload)).toBe(false);
  const change = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.as(), payload: { seat: { street_number: '333' } } });
  expect(change.statusCode, change.body).toBe(200);
  expect((await get('it')).rawPayload.equals(copy.rawPayload)).toBe(true);
  await t.dispatch(issued);
  expect((await get('it')).statusCode).toBe(200);
  expect(calls.at(-1)).toMatchObject({
    mode: 'test', op: 'delivery_pdf', revision: 3, status: 'dispatched', number: issued.number, terms_sha256: doc.terms_sha256,
    buyer: doc.buyer, shipping: doc.details.shipping, issuer: { address: doc.issuer.seat }, lines: [{ unit: 'PZ', quantity: doc.details.lines[0]!.quantity }],
  });
  expect(JSON.stringify(calls)).not.toMatch(/unit_price|vat_rate|email|delivery":|iban|contacts|client_reference_id|metadata|evidence_sha256|actor|cus_|cmp_|acct_/);
  expect(t.queue).toHaveLength(0);
  expect((await t.get('/v1/invoices')).json().data).toEqual([]);
});

it('refuses a stale PDF even if the draft is discarded while the worker is printing it', async () => {
  let cancel: (() => Promise<unknown>) | undefined;
  const t = await deliveries(undefined, async input => {
    const response = await handle(input);
    if (input.op === 'delivery_pdf') await cancel?.();
    return response;
  });
  const doc = await t.register('CANCEL-PDF');
  cancel = () => t.noteAction(url(doc) + '/cancel', discard(doc));
  const result = await t.get(url(doc) + '/pdf');
  expect(result.statusCode).toBe(412);
  expect(result.headers['content-type']).not.toContain('application/pdf');
  expect(result.headers.location).toBeUndefined();
  cancel = undefined;
  const cancelled = await t.get(url(doc) + '/pdf');
  expect(cancelled.headers['content-disposition']).toContain('TEST-ANNULLATO-DDT-');
});

it('rechecks cancellation and authorization after storage and never signs the stale document', async () => {
  const t = await deliveries();
  const doc = await t.number(await t.register('D-002'));
  await t.join(t.company, 'reviewer', 'accountant');
  const reviewer = t.as('reviewer');
  let action = '';
  let signed = 0;
  let hash = '';
  const store: Pick<ArtifactStore, 'putPdf' | 'downloadUrl'> = {
    async putPdf({ bytes, company, livemode }) {
      if (action === 'cancel') await t.noteAction(url(doc) + '/dispatch', { ...shipped(doc), action: 'cancel_unused' });
      if (action === 'revoke') {
        const removal = await t.call({ method: 'DELETE', url: '/v1/companies/' + t.company.id + '/members/reviewer',
          headers: { ...t.as(), 'if-match': '"1"' } });
        expect(removal.statusCode).toBe(204);
      }
      hash = sha256(bytes);
      return { key: pdfKey(company, livemode, hash), sha256: hash, bytes: bytes.length };
    },
    async downloadUrl(key, name, seconds) {
      signed++;
      return 'https://storage.example.invalid/' + key + '?ttl=' + seconds + '&file=' + name;
    },
  };
  Object.assign(t.artifacts, store);
  const path = url(doc) + '/pdf';
  const response = await t.get(path + '?redirect=false&version=2', reviewer);
  expect(response.statusCode, response.body).toBe(200);
  const name = 'TEST-OF-DDT-2026-000001-v2.pdf';
  const uri = 'https://storage.example.invalid/' + pdfKey(t.company.id, false, hash) + '?ttl=300&file=' + name;
  expect(response.json()).toEqual({ object: 'artifact_link', artifact: 'delivery_note', file_name: name, sha256: hash,
    url: uri, expires_at: '2026-12-07T10:05:00.000Z' });
  const redirect = await t.get(path, reviewer);
  expect(redirect.statusCode).toBe(302);
  expect(redirect.headers.location).toBe(uri);
  expect(signed).toBe(2);
  action = 'cancel';
  const changed = await t.get(path, reviewer);
  expect(changed.statusCode).toBe(412);
  expect(changed.headers.location).toBeUndefined();
  action = 'revoke';
  const revoked = await t.get(path, reviewer);
  expect(revoked.statusCode).toBe(404);
  expect(revoked.headers.location).toBeUndefined();
  expect(signed).toBe(2);
});
