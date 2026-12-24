import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { earliest, repeatable } from '../src/features/invoices/recurrence-source';
import { initial, inspectProposal, prepare, ready } from '../src/features/invoices/recurrence-commands';
import type { Invoice } from '../src/features/invoices/model';
import type { Proposal } from '../src/features/invoices/recurrence-model';

const day = '2027-01-30';
const hash = 'a'.repeat(64);
const uid = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const ctx = { company: 'cmp_' + uid, live: false };
const doc = {
  id: 'inv_' + uid, version: 5, review_hash: hash, date: '2027-01-29', livemode: false, number: '7',
  status: 'delivered', fiscal_issuance: 'issued', sdi: { operator_alarm: false },
  type: 'invoice', document_type: 'TD01', tax_regime: 'RF01', customer: 'cus_' + uid,
  customer_details: { type: 'it_business' }, customer_tax_ids: { tax_code: '12345678903' }, delivery: { channel: 'recipient_code' },
  document_channel: 'sdi', sdi_blocked: false, lines: [{ description: 'Quota servizio' }], totals: { document_total: '122.00' },
} as unknown as Invoice;

it('offers only eligible sales under the selected mode and protects the first adjusted date', () => {
  expect(repeatable(doc, false)).toBe(true);
  expect(repeatable({ ...doc, status: 'not_delivered', tax_regime: 'RF19' }, false)).toBe(true);
  expect(repeatable(doc, true)).toBe(false);
  for (const change of [
    { status: 'submitted' }, { fiscal_issuance: 'not_issued' }, { sdi: { operator_alarm: true } }, { origin_recurrence: {} },
    { customer: {} }, { tax_regime: 'RF11' }, { type: 'credit_note' }, { operation_regime: 'RF01' }, { customer_details: { type: 'foreign_business' } },
    { delivery: { channel: 'pa_office' } }, { references: {} }, { lines: [{ period: { from: day } }] }, { payment: { due_date: '2029-01-12' } },
    { totals: { document_total: '0.00' } }, { totals: { document_total: '-1.00' } },
  ]) expect(repeatable({ ...doc, ...change } as Invoice, false)).toBe(false);
  expect(earliest(doc, '2027-01-29')).toBe(day);
  expect(earliest(doc, '2027-02-01')).toBe('2027-02-01');
  const current = initial(doc, day);
  expect(current).toMatchObject({ start_date: '2027-02-28', cycles: '12', release_policy: 'review_each', reference: '' });
  expect(ready({ ...current, start_date: day, weekend: 'previous_friday' }, doc, day).date).toBe(false);
  expect(ready({ ...current, start_date: day, weekend: 'next_monday' }, doc, day).date).toBe(true);
  for (const cycles of ['0', '121', '1.0', '1e2', '02']) expect(ready({ ...current, cycles }, doc, day).cycles).toBe(false);
});

it('compares a proposal with the actual sale and policy even if a different proposal has a valid hash', async () => {
  const request = prepare({ ...initial(doc, day), start_date: day, reference: 'RIN-01', cycles: '1' }, doc);
  const generate = async (changed: object = {}) => {
    const terms = {
      ...request, company: ctx.company, livemode: false, customer: doc.customer, source_date: doc.date, source_number: doc.number,
      template: { ...doc, date: day }, customer_version: 1, profile_version: 1, payment_days: null,
      document_total: '122.00', calendar: [{ cycle: 1, month: '2027-01', scheduled_on: day, draft_on: day, due_date: null, adjustment: 'none' }],
      ...changed,
    };
    return { object: 'recurring_invoice_preview', ...terms, review_sha256: await checksum(terms) } as unknown as Proposal;
  };
  const proposal = await generate();
  await expect(inspectProposal(proposal, request, doc, ctx, day)).resolves.toEqual(proposal);
  for (const change of [{ reference: 'RIN-02' }, { release_policy: 'draft_only' }, { customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCF' },
    { template: { ...proposal.template, customer_tax_ids: {} } }, { livemode: true }, { source_number: '8' }]) {
    await expect(inspectProposal(await generate(change), request, doc, ctx, day)).rejects.toThrow();
  }
  await expect(inspectProposal(proposal, request, doc, ctx, '2027-01-31')).rejects.toThrow();
});
