import { expect, it } from 'vitest';
import { createPresetProfile, reviewForeignPurchase } from '@openfatture/domain';
import { checksum } from '../src/lib/checksum';
import { rightsFor } from '../src/features/access/rights';
import {
  inspectPair, inspectRegister, inspectSource, type Purchase, type Register,
} from '../src/features/invoices/foreign-model';

const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const id = 'fpu_' + suffix;
const ctx = { company: 'cmp_' + suffix, live: false };
const reviewed_on = '2026-12-03';
const original = { number: 'S-487', date: '2026-11-30', received_on: reviewed_on, sha256: 'b'.repeat(64) };
const purchase = { origin: 'foreign_supplier_invoice', kind: 'services', currency: 'EUR',
  supplier: { name: 'Fornitore', tax_regime: 'RF18', tax_id: '123456789', address: { country: 'IE', street: 'Example Road', city: 'Dublin' } },
  original, operation_on: '2026-11-30', lines: [{ amount: '49.00', vat_rate: '22.00', description: 'Software' }] };
const { identity, seat } = createPresetProfile('srl');
const reviewed = reviewForeignPurchase(purchase, reviewed_on);
async function fixture(changes: object = {}) {
  const terms = {
    ...reviewed, company: ctx.company, livemode: false, reviewed_on, profile_version: 1,
    buyer: { identity, seat, tax_regime: 'RF01' }, example: { number: 'TEST-AF/0', bytes: 42, schemas: ['xsd'], test_marker: true, sha256: 'a'.repeat(64) },
    ...changes,
  };
  return { ...terms, id, object: 'foreign_purchase', recorded: { actor: { id: 'alice', type: 'user' }, at: '2026-12-03T08:00:00.000Z' },
    self_invoice: 'sinv_' + suffix, classification_checked: true, prior_filing_checked: true, review_sha256: await checksum(terms) } as Purchase;
}

it('requires a separate grant and company access without inferring sale permissions', () => {
  for (const role of ['owner', 'admin', 'approver'] as const) {
    expect(rightsFor({ role })).toMatchObject({ foreign: true, recordForeign: true });
  }
  expect(rightsFor({ role: 'accountant' })).toMatchObject({ foreign: true, recordForeign: false });
  expect(rightsFor({ role: 'viewer' }).foreign).toBe(false);
  expect(rightsFor({ role: 'member' }).foreign).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['self_invoices:write'] }).foreign).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['company:read', 'received_invoices:review'] }).foreign).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['company:read', 'self_invoices:read'] })).toMatchObject({ foreign: true, recordForeign: false });
  expect(rightsFor({ role: 'member', scopes: ['company:read', 'self_invoices:write'] })).toMatchObject({
    foreign: true, recordForeign: true, issue: false, send: false, received: false, invoices: false });
});

it('checks purchase dates, totals, type and evidence even if an incorrect review was rehashed', async () => {
  const row = await fixture();
  await expect(inspectSource(row, ctx, id)).resolves.toBe(row);
  await expect(inspectSource(row, { ...ctx, live: true }, id)).rejects.toThrow();
  await expect(inspectSource(row, { ...ctx, company: 'other' }, id)).rejects.toThrow();
  await expect(inspectSource(row, ctx, id + 'x')).rejects.toThrow();
  for (const wrong of [
    { ...row, review_sha256: 'f'.repeat(64) }, { ...row, self_invoice: null },
    await fixture({ assessment: { ...row.assessment, document_type: 'TD19' } }),
    await fixture({ assessment: { ...row.assessment, tax: '11.00' } }),
    await fixture({ assessment: { ...row.assessment, date_basis: 'operation_on' } }),
    await fixture({ example: { ...row.example, test_marker: false } }),
  ]) await expect(inspectSource(wrong, ctx, id)).rejects.toThrow();
  expect(() => inspectPair(row, { id: row.self_invoice, foreign_purchase: row.id })).toThrow();
});

it('filters by case without admitting duplicate or foreign rows or trapping an empty cursor page', async () => {
  const source = await fixture();
  const header = { ...source, supplier_name: purchase.supplier.name, supplier_country: 'IE', original, kind: 'services' };
  const page = { object: 'list', data: [header], next_cursor: 'token', has_more: true } as Register;
  expect(inspectRegister(page, ctx, 'services')).toBe(page);
  expect(inspectRegister({ ...page, data: [] }, ctx, '').next_cursor).toBe('token');
  expect(() => inspectRegister(page, ctx, 'intra_eu_goods')).toThrow();
  expect(() => inspectRegister(page, ctx, '', 'token')).toThrow();
  expect(() => inspectRegister({ ...page, data: [...page.data, ...page.data] }, ctx, '')).toThrow();
  expect(() => inspectRegister(page, { ...ctx, live: true }, '')).toThrow();
});
