import { createPresetProfile } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa';
import { expect, it } from 'vitest';
import { handle } from '../src/handler.js';

const { cockpit: _cockpit, ...buyer } = createPresetProfile('srl');
const purchase = {
  origin: 'foreign_supplier_invoice', kind: 'services', currency: 'EUR',
  supplier: { name: 'Fornitore & Esempio', tax_id: '1234567AA', tax_regime: 'RF18',
    address: { country: 'IE', street: 'Example Road', street_number: '3', city: 'Dublin' } },
  original: { number: 'S-487', date: '2026-11-30', received_on: '2026-12-03', sha256: 'a'.repeat(64) },
  operation_on: '2026-11-29', lines: [{ amount: '49.00', vat_rate: '22.00', description: 'Software' }],
};
const request = { op: 'self_invoice_example', buyer, purchase, reception_date: '2026-12-03',
  schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'] };

it('validates the marked example against both formats with the buyer as the issuer', async () => {
  for (const sequence of [undefined, 23]) {
    const reply = await handle({ ...request, test_sequence: sequence });
    if (!reply.ok || reply.op !== 'self_invoice_example') throw new Error(JSON.stringify(reply));
    expect(reply.report.valid).toBe(true);
    expect(reply.report.issues).toEqual([]);
    expect(reply.report.schemas).toEqual(request.schemas.map(schema => ({ schema, valid: true })));
    expect(reply.xml).toContain(`<Numero>TEST-AF/${sequence ?? 0}</Numero>`);
    expect(reply.xml).toContain(TEST_MODE_CAUSALE);
    expect(reply.xml).toContain('<SoggettoEmittente>CC</SoggettoEmittente>');
    expect(reply.xml).toContain(`<IdCodice>${buyer.identity.vat_number}</IdCodice>`);
    expect(reply.xml).not.toContain(purchase.original.sha256);
  }
});

it('has no live or free numbering option and rejects invalid or excluded purchases', async () => {
  for (const override of [
    { mode: 'live' }, { number: 'AF/234' }, { test_sequence: null }, { test_sequence: 0 },
    { test_sequence: 1000000000 }, { buyer: null }, { purchase: null }, { schemas: [] },
    { reception_date: '2026-12-02' }, { purchase: { ...purchase, document_type: 'TD18' } },
    { purchase: { ...purchase, kind: 'services_outside_italy', lines: [{ ...purchase.lines[0], vat_rate: '0.00' }] } },
  ]) {
    expect(await handle({ ...request, ...override })).toEqual({ ok: false, op: request.op, error: 'invalid_request' });
  }
});
