import { describe, expect, it } from 'vitest';
import { el, opt, parseXml, validateL1, type InvoiceKey, type XmlElement } from '../src/index.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES_DIR } from '../scripts/gen-fixtures.js';

interface Line { readonly price: string; readonly quantity?: string; readonly total: string; readonly rate?: string; readonly discounts?: ReadonlyArray<{ type?: 'SC' | 'MG'; percent?: string; amount?: string }> }
interface Summary { readonly rate: string; readonly taxable: string; readonly tax: string; readonly rounding?: string }

/** A minimal ordinary document: only what the arithmetic rules read. */
function document(lines: readonly Line[], summaries: readonly Summary[], general: Record<string, string> = {}): XmlElement {
  return el('p:FatturaElettronica', [
    el('FatturaElettronicaHeader', [el('DatiTrasmissione', [el('FormatoTrasmissione', 'FPR12'), el('CodiceDestinatario', 'SBX0000')])]),
    el('FatturaElettronicaBody', [
      el('DatiGenerali', [el('DatiGeneraliDocumento', [el('TipoDocumento', general.type ?? 'TD01'), el('Data', general.date ?? '2026-12-01'), el('Numero', general.number ?? '1'), opt('Art73', general.art73)])]),
      el('DatiBeniServizi', [
        lines.map((line, index) => el('DettaglioLinee', [
          el('NumeroLinea', String(index + 1)), opt('Quantita', line.quantity), el('PrezzoUnitario', line.price),
          (line.discounts ?? []).map(discount => el('ScontoMaggiorazione', [el('Tipo', discount.type ?? 'SC'), opt('Percentuale', discount.percent), opt('Importo', discount.amount)])),
          el('PrezzoTotale', line.total), el('AliquotaIVA', line.rate ?? '22.00'),
        ])),
        summaries.map(summary => el('DatiRiepilogo', [el('AliquotaIVA', summary.rate), opt('Arrotondamento', summary.rounding), el('ImponibileImporto', summary.taxable), el('Imposta', summary.tax)])),
      ]),
    ]),
  ], { versione: 'FPR12' });
}
const codes = (tree: XmlElement, context = {}) => validateL1(tree, { reception_date: '2026-12-31', ...context }).map(issue => issue.code);
const line = (total: string, extra: Partial<Line> = {}): Line => ({ price: '500.00', quantity: '100.00', total, ...extra });
const summary = (taxable: string, tax: string): Summary => ({ rate: '22.00', taxable, tax });

describe('00423 PrezzoTotale, with the examples of Elenco controlli 2.1', () => {
  it('case 1: discounts as amounts are summed: 48000.00', () => {
    const discounts = [{ amount: '10.05' }, { amount: '5.25' }, { amount: '4.70' }];
    expect(codes(document([line('48000.00', { discounts })], [summary('48000.00', '10560.00')]))).toEqual([]);
    expect(codes(document([line('48000.01', { discounts })], [summary('48000.01', '10560.00')]))).toEqual(['00423']);
  });

  it('case 2: percentages cascade: 42092.05875, so 42092.05 and 42092.06 both pass, 42092.04 does not', () => {
    const discounts = [{ percent: '8.50' }, { percent: '5.15' }, { percent: '3.00' }];
    for (const total of ['42092.05', '42092.06', '42092.05875']) expect(codes(document([line(total, { discounts })], [summary(total, '9260.25')])), total).toEqual([]);
    expect(codes(document([line('42092.04', { discounts })], [summary('42092.04', '9260.25')]))).toEqual(['00423']);
  });

  it('case 3: mixed blocks apply in order, and with both an amount and a percentage only the amount counts: 41056.12', () => {
    const discounts = [{ percent: '8.50' }, { percent: '5.15', amount: '23.56' }, { amount: '15.00' }, { percent: '2.00' }];
    expect(codes(document([line('41056.12', { discounts })], [summary('41056.12', '9032.35')]))).toEqual([]);
  });

  it('applies surcharges (MG), defaults Quantita to 1 and reads negative prices', () => {
    expect(codes(document([line('110.00', { price: '100.00', quantity: undefined, discounts: [{ type: 'MG', percent: '10.00' }] })], [summary('110.00', '24.20')]))).toEqual([]);
    expect(codes(document([{ price: '-500.00', total: '-500.00' }, { price: '600.00', total: '600.00' }], [summary('100.00', '22.00')]))).toEqual([]);
  });
});

describe('00421 and 00422 tolerances', () => {
  it('00421 compares with the exact value: 22% of 6819.29 is 1500.2438, so 1500.24 and 1500.25 pass and 1500.26 does not', () => {
    expect(codes(document([line('6819.29', { price: '6819.29', quantity: undefined })], [summary('6819.29', '1500.24')]))).toEqual([]);
    expect(codes(document([line('6819.29', { price: '6819.29', quantity: undefined })], [summary('6819.29', '1500.25')]))).toEqual([]);
    expect(codes(document([line('6819.29', { price: '6819.29', quantity: undefined })], [summary('6819.29', '1500.26')]))).toEqual(['00421']);
  });

  it('00422 passes under 1.00 of difference per rate and fails at 1.00, counting Arrotondamento', () => {
    const one = (taxable: string, rounding?: string) => document([line('100.00', { price: '100.00', quantity: undefined })], [{ rate: '22.00', taxable, tax: (Number(taxable) * 0.22).toFixed(2), ...(rounding ? { rounding } : {}) }]);
    expect(codes(one('100.99'))).toEqual([]);
    expect(codes(one('101.00'))).toEqual(['00422']);
    expect(codes(one('101.00', '1.00'))).toEqual([]);
  });
});

describe('uniqueness: 00404 (own registry) and 00409 (inside a batch)', () => {
  it('passes the SdI key to the registry: supplier, number, year, or the date with Art73', () => {
    const keys: InvoiceKey[] = [];
    codes(document([line('48000.00', { price: '480.00' })], [summary('48000.00', '10560.00')], { number: 'FV-1', art73: 'SI' }), { invoice_registered: (key: InvoiceKey) => { keys.push(key); return false; } });
    expect(keys).toEqual([{ supplier: '', number: 'FV-1', year: 2026, date: '2026-12-01', document_type: 'TD01' }]);
  });

  it('lets a TD04 share number and year with a TD01 in a batch, never with another TD04', async () => {
    const batch = (types: [string, string]) => {
      const bodies = types.map(type => document([line('100.00', { price: '1.00' })], [summary('100.00', '22.00')], { type, number: '7' }).children![1]!);
      const base = document([], []);
      return { ...base, children: [base.children![0]!, ...bodies] };
    };
    expect(codes(batch(['TD01', 'TD04']))).toEqual([]);
    expect(codes(batch(['TD04', 'TD04']))).toEqual(['00409']);
    expect(codes(batch(['TD01', 'TD01']))).toEqual(['00409']);
  });
});

describe('robustness', () => {
  it('never throws on a document that fails the schema, and reads nothing it cannot parse', () => {
    expect(validateL1(el('p:FatturaElettronica', []))).toEqual([]);
    expect(codes(document([{ price: 'abc', total: '1.00', rate: 'x' }], [{ rate: 'x', taxable: '1.00', tax: '0.22' }]))).toEqual([]);
  });

  it('points at the element, with the index of repeated elements, and carries IT/EN text and the source', async () => {
    const xml = readFileSync(path.join(FIXTURES_DIR, 'l1/00423.xml'));
    const [issue] = validateL1(await parseXml(xml), { reception_date: '2026-12-01' });
    expect(issue).toMatchObject({
      code: '00423', layer: 'L1', severity: 'error', path: '/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[1]/PrezzoTotale',
      params: { expected: '1200.00', found: '1200.02' }, source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf',
    });
    expect(issue!.message.it).toContain('Prezzo totale');
    expect(issue!.fix.en).toContain('Recompute');
  });
});
