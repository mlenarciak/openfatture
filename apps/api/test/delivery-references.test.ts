import { expect, it } from 'vitest';
import { books, line, saleInput, sales } from './support/books.js';

it('compares a DDT preview without allowing unreserved quantities through invoice create or patch', async () => {
  const t = await books();
  const references = { delivery_notes: [
    { number: 'A/101', date: '2026-12-01', lines: [1] }, { number: 'A/102', date: '2026-12-07', lines: [2] },
  ] };
  const draft = { ...saleInput, document_type: 'TD24', lines: [line('15.00'), line('25.00')] };
  const sale = { ...draft, references };
  const preview = await t.post(sales + '/preview', sale);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json()).toMatchObject({ references, document_type: 'TD24', totals: { document_total: '48.80' } });
  const a = await t.post(sales, sale);
  expect(a.statusCode, a.body).toBe(422);
  expect(a.json().errors[0].code).toBe('delivery_notes.requires_consolidation');
  expect((await t.get(sales)).json().data).toEqual([]);
  const url = t.doc(await t.draft(draft));
  const b = await t.call({ method: 'PATCH', url, headers: { ...t.as(), 'if-match': '"1"' }, payload: { references } });
  expect(b.statusCode, b.body).toBe(422);
  expect(b.json().errors[0].code).toBe('delivery_notes.requires_consolidation');
  expect((await t.get(url)).json().references).toBeUndefined();
  expect(t.queue).toHaveLength(0);
});
