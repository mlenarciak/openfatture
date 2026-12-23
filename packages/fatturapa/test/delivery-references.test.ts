import { describe, expect, it } from 'vitest';
import { derive, invoiceToInput } from '@openfatture/domain';
import { renderInvoice, validateInvoiceXml } from '../src/index.js';
import { deliveryCase, deriveCase, TODAY } from './fixtures/cases.js';

const entry = deliveryCase();
const { invoice, context } = deriveCase(entry);
const { delivery_notes: notes } = entry.input.references;
const source = { issuer: entry.profile, number: entry.number, mode: 'test' as const };
const path = '/FatturaElettronica/FatturaElettronicaBody[1]/DatiGenerali/DatiDDT';

describe('deferred goods DDT partition', () => {
  it('renders only the corresponding line numbers, in order, and maps every element back to its source', async () => {
    const result = renderInvoice({ ...source, invoice });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.xml).toContain('<TipoDocumento>TD24</TipoDocumento>');
    expect(result.xml.replace(/>\s+</g, '><')).toContain('</DatiOrdineAcquisto><DatiDDT><NumeroDDT>DDT &amp; 61</NumeroDDT><DataDDT>' + TODAY +
      '</DataDDT><RiferimentoNumeroLinea>1</RiferimentoNumeroLinea><RiferimentoNumeroLinea>2</RiferimentoNumeroLinea></DatiDDT>' +
      '<DatiDDT><NumeroDDT>DDT/62</NumeroDDT><DataDDT>' + TODAY + '</DataDDT><RiferimentoNumeroLinea>3</RiferimentoNumeroLinea></DatiDDT>');
    expect(result.pointers[path + '[1]/RiferimentoNumeroLinea[2]']).toEqual({ target: 'invoice', pointer: '/references/delivery_notes/0/lines/1' });
    expect(result.pointers[path + '[2]/NumeroDDT']).toEqual({ target: 'invoice', pointer: '/references/delivery_notes/1/number' });
    expect(derive(invoiceToInput(invoice), context).invoice?.references).toEqual(entry.input.references);
    const report = await validateInvoiceXml(result.xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY });
    expect(report.valid, JSON.stringify(report)).toBe(true);
  });

  it('omits redundant line references only for a complete document', async () => {
    const { invoice: single } = derive({ ...entry.input, references: { delivery_notes: [{ ...notes[0], lines: [1, 2, 3] }] } }, context);
    const result = renderInvoice({ ...source, invoice: single! });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.xml).toContain('<DatiDDT>');
    expect(result.xml).not.toContain('RiferimentoNumeroLinea');
    expect((await validateInvoiceXml(result.xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY })).valid).toBe(true);
  });

  it.each([
    ['empty', []],
    ['missing line', [notes[0]]],
    ['same line twice', [...notes.slice(0, 1), { ...notes[1], lines: [2, 3] }]],
    ['unordered', [{ ...notes[0], lines: [3, 1, 2] }]],
    ['line out of range', [{ ...notes[0], lines: [1, 2, 3, 4] }]],
    ['fractional', [{ ...notes[0], lines: [1, 2, 3.5] }]],
    ['other month', [notes[0], { ...notes[1], date: '2026-11-30' }]],
    ['after invoice', [notes[0], { ...notes[1], date: '2026-12-02' }]],
    ['same number', [notes[0], { ...notes[1], number: 'ddt & 61' }]],
    ['malformed number', [notes[0], { ...notes[1], number: 'DDT\n2' }]],
    ['blank number', [notes[0], { ...notes[1], number: ' ' }]],
    ['extra field', [notes[0], { ...notes[1], extra: true }]],
  ] as const)('rejects %s both on input and on a changed render message', (_name, delivery_notes) => {
    const references = { delivery_notes };
    expect(derive({ ...entry.input, references }, context).errors[0]?.pointer).toMatch(/^\/references\/delivery_notes/);
    const altered = { ...invoice, references } as unknown as typeof invoice;
    expect(renderInvoice({ ...source, invoice: altered })).toMatchObject({ ok: false, errors: [{ code: 'render.delivery_notes' }] });
  });

  it('does not silently attach a transport reference to an immediate invoice or a generated row', () => {
    expect(derive({ ...entry.input, document_type: 'TD01' }, context).errors[0]?.code).toBe('invalid_delivery_notes');
    expect(renderInvoice({ ...source, invoice: { ...invoice, lines: invoice.lines.map(line => ({ ...line, derived: true })) } })).toMatchObject({ ok: false });
    expect(derive({ ...entry.input, references: undefined }, context).errors).toEqual([]);
  });
});
