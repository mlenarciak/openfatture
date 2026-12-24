import { describe, expect, it } from 'vitest';
import { childAt, hasTestModeMarker, located, prepareXml, renderSelfInvoiceExample, TEST_MODE_CAUSALE, textAt, validateInvoiceXml } from '../src/index.js';
import { TODAY } from './fixtures/cases.js';
import { foreignExamples } from './fixtures/self-invoices.js';

describe('foreign supplier invoices reviewed on the buyer side', () => {
  it.each(foreignExamples)('$type keeps the parties, reference and accounting amounts in their own blocks', async ({ type, buyer, purchase }) => {
    const { xml, tree } = renderSelfInvoiceExample({ purchase, buyer, as_of: TODAY });
    const h = childAt(located(tree), 'FatturaElettronicaHeader');
    const g = childAt(located(tree), 'FatturaElettronicaBody', 'DatiGenerali');
    const supplier = childAt(h, 'CedentePrestatore');
    const recipient = childAt(h, 'CessionarioCommittente');
    expect(textAt(h, 'SoggettoEmittente')).toBe('CC');
    expect(textAt(h, 'DatiTrasmissione', 'IdTrasmittente', 'IdCodice')).toBe(buyer.identity.tax_code);
    expect(textAt(h, 'DatiTrasmissione', 'CodiceDestinatario')).toBe('0000000');
    expect(textAt(supplier, 'DatiAnagrafici', 'IdFiscaleIVA', 'IdPaese')).toBe(purchase.supplier.address.country);
    expect(textAt(supplier, 'DatiAnagrafici', 'IdFiscaleIVA', 'IdCodice')).toBe(purchase.supplier.tax_id);
    expect(textAt(supplier, 'DatiAnagrafici', 'RegimeFiscale')).toBe('RF18');
    expect(textAt(supplier, 'Sede', 'CAP')).toBe('00000');
    expect(textAt(recipient, 'DatiAnagrafici', 'IdFiscaleIVA', 'IdPaese')).toBe('IT');
    expect(textAt(recipient, 'DatiAnagrafici', 'IdFiscaleIVA', 'IdCodice')).toBe(buyer.identity.vat_number);
    expect(textAt(g, 'DatiGeneraliDocumento', 'TipoDocumento')).toBe(type);
    expect(textAt(g, 'DatiGeneraliDocumento', 'Numero')).toBe('TEST-AF/0');
    expect(textAt(g, 'DatiGeneraliDocumento', 'Data')).toBe(type === 'TD19' ? '2026-11-29' : TODAY);
    expect(textAt(g, 'DatiGeneraliDocumento', 'Causale')).toBe(TEST_MODE_CAUSALE);
    expect(textAt(g, 'DatiGeneraliDocumento', 'ImportoTotaleDocumento')).toBe('59.78');
    expect(textAt(g, 'DatiFattureCollegate', 'IdDocumento')).toBe('SRC/487');
    expect(textAt(g, 'DatiFattureCollegate', 'Data')).toBe('2026-11-30');
    expect(xml).not.toMatch(/DatiBollo|DatiPagamento|Allegati|DatiRitenuta|DatiCassaPrevidenziale/);
    expect(xml).not.toContain(purchase.original.sha256);
    expect(xml).toContain('Fornitore &amp; Esempio');
    expect(hasTestModeMarker(tree)).toBe(true);
    for (const reception_date of [TODAY, '2027-01-11'] as const) {
      const report = await validateInvoiceXml(xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date });
      expect(report.issues).toEqual([]);
      expect(report.valid).toBe(true);
    }
    await expect(prepareXml(xml, { kind: 'self', transmitter_tax_code: buyer.identity.tax_code, progressivo_invio: '2' }))
      .rejects.toMatchObject({ reason: 'test_mode' });
    await expect(prepareXml(xml, { kind: 'aruba', progressivo_invio: '2' })).rejects.toMatchObject({ reason: 'test_mode' });
  });

  it('labels every sample, escapes values and renders each distinct rate once', async () => {
    const { buyer, purchase } = foreignExamples[0];
    const lines = [...purchase.lines, { amount: '5.00', vat_rate: '10.00', description: '<cost> & fee' }, ...purchase.lines];
    const { xml } = renderSelfInvoiceExample({ purchase: { ...purchase, lines }, buyer, as_of: TODAY, test_sequence: 4 });
    expect(xml.match(/<DatiRiepilogo>/g)).toHaveLength(2);
    expect(xml.match(/<DettaglioLinee>/g)).toHaveLength(3);
    expect(xml).toContain('<Numero>TEST-AF/4</Numero>');
    expect(xml).toContain('&lt;cost&gt; &amp; fee');
    expect((await validateInvoiceXml(xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY })).valid).toBe(true);
  });

  it('excludes a below-limit non-territorial transaction and represents a larger one with N2.2', async () => {
    const { buyer, purchase } = foreignExamples[0];
    const doc = (amount: string) => renderSelfInvoiceExample({ buyer, as_of: TODAY,
      purchase: { ...purchase, kind: 'services_outside_italy', lines: [{ ...purchase.lines[0], amount, vat_rate: '0.00' }] } });
    expect(() => doc('5000.00')).toThrow('outside_reporting');
    const { xml } = doc('5000.01');
    expect(xml.match(/<Natura>N2.2<\/Natura>/g)).toHaveLength(2);
    expect(xml).not.toContain('DatiBollo');
    expect((await validateInvoiceXml(xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY })).valid).toBe(true);
  });

  it('rejects deliberate role changes, an invalid Italian buyer and a supplied fiscal number', () => {
    const { buyer, purchase } = foreignExamples[1];
    const data = { buyer, purchase, as_of: TODAY };
    expect(() => renderSelfInvoiceExample({ ...data, purchase: { ...purchase, emitter: 'CC' } })).toThrow();
    expect(() => renderSelfInvoiceExample({ ...data, buyer: { ...buyer, identity: { ...buyer.identity, vat_number: '' } } })).toThrow();
    expect(() => renderSelfInvoiceExample({ ...data, purchase: { ...purchase, number: '999/2026' } })).toThrow();
    for (const test_sequence of [0, -4, 1.5, 1e10]) {
      expect(() => renderSelfInvoiceExample({ ...data, test_sequence })).toThrow('test_sequence');
    }
  });
});
