import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { rightsFor } from '../src/features/access/rights';
import { inspectList, inspectQuote, linked, validReference, type Quote, type QuoteList } from '../src/features/invoices/quote-model';
import type { Invoice } from '../src/features/invoices/model';

const id = 'qte_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const invoice = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const ctx = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', live: false };
const actor = { type: 'user', id: 'alice' };
const recorded_at = '2026-12-10T10:00:00.000Z';
const total = '122.00';
const hash = 'a'.repeat(64);

async function fixture() {
  const terms = {
    object: 'quote', id, company: ctx.company, livemode: false, reference: 'OFF/01', valid_until: '2026-12-10',
    offer: { type: 'invoice', date: '2026-12-07', document_type: 'TD01', review_hash: hash, totals: { document_total: total } },
  };
  const quote_sha256 = await checksum(terms);
  const choice = { actor, recorded_at, occurred_on: '2026-12-09', quote_sha256, channel: 'email', action: 'accept', evidence_sha256: 'b'.repeat(64) };
  const decision_sha256 = await checksum(choice);
  const decision = { ...choice, decision_sha256 };
  const conversion = { actor, recorded_at, decision_sha256, expected_total: total, date: '2026-12-09', invoice, draft_review_hash: hash };
  return { ...terms, quote_sha256, status: 'converted', decision, conversion } as unknown as Quote;
}

it('keeps commercial authority independent of issuance, draft creation and customer reads', () => {
  expect(rightsFor({ role: 'member', scopes: ['quotes:decide'] })).toMatchObject({
    quotes: true, decideQuote: true, customers: false, invoices: false, prepareQuote: false, convertQuote: false, send: false,
  });
  expect(rightsFor({ role: 'member', scopes: ['quotes:write', 'invoices:read'] })).toMatchObject({
    quotes: true, decideQuote: false, prepareQuote: true, convertQuote: false, draft: false,
  });
  expect(rightsFor({ role: 'member', scopes: null })).toMatchObject({ quotes: true, decideQuote: false, convertQuote: true });
  expect(rightsFor({ role: 'member', scopes: ['invoices:issue', 'invoices:send'] })).toMatchObject({ quotes: false, decideQuote: false });
  expect(rightsFor({ role: 'approver', scopes: null })).toMatchObject({ quotes: true, decideQuote: true, convertQuote: true });
});

it('binds original terms, confirmation and linked draft to the current source, tenant and mode', async () => {
  const row = await fixture();
  expect(await inspectQuote(row, ctx, id)).toEqual(row);
  expect(await inspectQuote({ ...row, decision: null, conversion: null, status: 'expired' }, ctx)).toMatchObject({ status: 'expired' });
  for (const patch of [
    { company: 'other' }, { livemode: true }, { reference: 'different' }, { quote_sha256: hash }, { status: 'open' },
    { decision: null }, { decision: { ...row.decision!, channel: 'portal' } }, { conversion: null },
    { conversion: { ...row.conversion!, date: '2026-12-08' } }, { conversion: { ...row.conversion!, decision_sha256: hash } },
    { conversion: { ...row.conversion!, expected_total: '122.01' } }, { conversion: { ...row.conversion!, invoice: id } },
  ]) await expect(inspectQuote({ ...row, ...patch } as Quote, ctx)).rejects.toThrow();
  await expect(inspectQuote(row, ctx, 'other')).rejects.toThrow();
  const original = { id: invoice, livemode: false, origin_quote: { id, quote_sha256: row.quote_sha256, draft_review_hash: hash } } as Invoice;
  expect(linked(original, row)).toEqual(original);
  for (const bad of [{ id: 'other' }, { livemode: true }, { origin_quote: undefined }, { origin_quote: { ...original.origin_quote!, draft_review_hash: 'c'.repeat(64) } }]) {
    expect(() => linked({ ...original, ...bad }, row)).toThrow();
  }
});

it('rejects duplicate, incomplete or mismatched filtered pages and unsafe references', async () => {
  expect(validReference('A-1.0/26')).toBe(true);
  for (const reference of ['', ' ', '.abc', 'a@x', 'a"b', 'X'.repeat(49)]) expect(validReference(reference)).toBe(false);
  const row = { ...await fixture(), invoice };
  const page = { object: 'list', has_more: true, next_cursor: 'c', data: [row] } as unknown as QuoteList;
  expect(inspectList(page, ctx, 'converted')).toBe(page);
  expect(() => inspectList(page, ctx, 'open')).toThrow();
  expect(() => inspectList(page, ctx, 'converted', 'c')).toThrow();
  expect(() => inspectList({ ...page, data: page.data.concat(page.data) }, ctx)).toThrow();
  expect(() => inspectList({ ...page, has_more: false }, ctx)).toThrow();
});
