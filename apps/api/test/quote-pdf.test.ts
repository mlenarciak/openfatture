import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { WorkerRequest } from '@openfatture/fatturapa-worker/contract';
import { pdfKey, type ArtifactStore } from '../src/artifacts.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { books, saleInput } from './support/books.js';
import { offers, path } from './support/quotes.js';

it('keeps the original bilingual offer printable independently of later seller changes, decisions and conversion', async () => {
  const t = await offers();
  const { url, choice, quote } = await t.save();
  const get = (lang: string) => t.call({ url: url + '/pdf', headers: { ...t.as(), 'accept-language': lang } });
  const first = await get('it');
  expect(first.statusCode).toBe(200);
  expect(first.headers).toMatchObject({
    'content-type': 'application/pdf', 'content-language': 'it', 'cache-control': 'private, no-store', 'openfatture-artifact': 'quote',
    'content-disposition': 'attachment; filename="TEST-Preventivo-' + quote.id.slice(-8) + '.pdf"',
  });
  expect(first.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  const english = await get('en');
  expect(english.headers['content-language']).toBe('en');
  expect(english.rawPayload.equals(first.rawPayload)).toBe(false);
  expect((await t.get(url)).json()).toEqual(quote);
  expect((await t.get('/v1/invoices')).json().data).toEqual([]);
  const decision = (await t.post(url + '/decisions', choice)).json().decision;
  const invoice = await t.post(url + '/draft', {
    date: choice.occurred_on, decision_sha256: decision.decision_sha256, expected_total: quote.offer.totals.document_total, terms_checked: true,
  });
  expect(invoice.statusCode, invoice.body).toBe(200);
  const edit = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.as(), payload: { seat: { street_number: '33' } } });
  expect(edit.statusCode).toBe(200);
  t.advance(12);
  expect((await get('it')).rawPayload.equals(first.rawPayload)).toBe(true);
  expect((await get('en')).rawPayload.equals(english.rawPayload)).toBe(true);
  expect(t.queue).toHaveLength(0);
});

it('limits the rendering boundary to printed terms and excludes bank and customer metadata', async () => {
  const calls: WorkerRequest[] = [];
  const t = await books(undefined, async input => {
    calls.push(input);
    return handle(input);
  });
  const offer = { ...saleInput, customer: { ...saleInput.customer, email: 'private@example.invalid' },
    client_reference_id: 'private-attribution', metadata: { comment: 'private-value' } };
  const reviewed = (await t.post('/v1/invoices/preview', offer)).json();
  const response = await t.post(path, { reference: 'OFF-007', valid_until: '2026-12-10', offer, review_hash: reviewed.review_hash });
  expect(response.statusCode, response.body).toBe(201);
  const quote = response.json();
  const url = path + '/' + quote.id + '/pdf';
  expect((await t.get(url, t.keyFor('invoices:read'))).statusCode).toBe(403);
  expect((await t.get(url, t.as('owner', 'live'))).statusCode).toBe(404);
  const other = await t.create('owner');
  expect((await t.get(url, t.as('owner', 'test', other.id))).statusCode).toBe(404);
  expect((await t.call({ method: 'HEAD', url, headers: t.as() })).statusCode).toBe(404);
  expect(calls).toHaveLength(0);
  expect((await t.get(url, t.keyFor('quotes:read'))).statusCode).toBe(200);
  expect(calls).toMatchObject([{ op: 'pdf', status: 'quote', mode: 'test', quote: {
    reference: 'OFF-007', quote_sha256: quote.quote_sha256, valid_until: '2026-12-10',
  } }]);
  expect(JSON.stringify(calls)).not.toMatch(/private-|private@|bank_accounts|iban|contacts|client_reference_id|metadata|evidence_sha256/);
});

it('validates the hosted object and rechecks authorization after object storage before signing a link', async () => {
  const t = await offers();
  const { url, quote } = await t.save();
  const { id } = t.company;
  await t.join(t.company, 'reviewer', 'accountant');
  let revoke = false;
  let corrupt = false;
  let signed = 0;
  let last: Buffer | undefined;
  const store: Pick<ArtifactStore, 'putPdf' | 'downloadUrl'> = {
    async putPdf({ bytes, company, livemode }) {
      last = bytes;
      if (revoke) {
        const removal = await t.call({ method: 'DELETE', url: '/v1/companies/' + id + '/members/reviewer',
          headers: { ...t.as(), 'if-match': '"1"' } });
        expect(removal.statusCode).toBe(204);
      }
      const digest = sha256(bytes);
      return { key: pdfKey(company, corrupt || livemode, digest), sha256: digest, bytes: bytes.length };
    },
    async downloadUrl(key, name, seconds) {
      signed++;
      return 'https://storage.example.invalid/' + key + '?ttl=' + seconds + '&file=' + name;
    },
  };
  Object.assign(t.artifacts, store);
  const pdf = url + '/pdf';
  const reviewer = t.as('reviewer');
  const hosted = await t.get(pdf + '?redirect=false', reviewer);
  expect(hosted.statusCode, hosted.body).toBe(200);
  const hash = sha256(last!);
  const file = 'TEST-Preventivo-' + quote.id.slice(-8) + '.pdf';
  const uri = 'https://storage.example.invalid/' + pdfKey(id, false, hash) + '?ttl=300&file=' + file;
  expect(hosted.json()).toEqual({ object: 'artifact_link', artifact: 'quote', sha256: hash, url: uri, file_name: file,
    expires_at: '2026-12-07T10:05:00.000Z' });
  const redirect = await t.get(pdf, reviewer);
  expect(redirect.statusCode).toBe(302);
  expect(redirect.headers.location).toBe(uri);
  expect(signed).toBe(2);
  corrupt = true;
  expect((await t.get(pdf)).statusCode).toBe(500);
  corrupt = false;
  revoke = true;
  const revoked = await t.get(pdf, reviewer);
  expect(revoked.statusCode, revoked.body).toBe(404);
  expect(revoked.headers.location).toBeUndefined();
  expect(signed).toBe(2);
});
