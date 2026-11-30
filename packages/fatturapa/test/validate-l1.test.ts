import { describe, expect, it } from 'vitest';
import { el, opt, parseXml, validateInvoiceXml, validateL1, type InvoiceKey, type XmlElement } from '../src/index.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES_DIR } from '../scripts/gen-fixtures.js';
import { PRIVATE_TAX_CODE } from './fixtures/cases.js';

const fixture = (file: string) => readFileSync(path.join(FIXTURES_DIR, file), 'utf8');
const BOTH_SCHEMAS = ['fatturapa-1.2.3', 'fatturapa-1.2.4'] as const;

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
    expect(keys).toEqual([{ supplier: '', number: 'FV-1', year: 2026, date: '2026-12-01', document_type: 'TD01', credit_note: false }]);
  });

  /** A document with parties: only what the 00404 key reads. */
  const withParties = (tree: XmlElement, supplier: string, customer: string, emitter?: string): XmlElement => {
    const party = (name: string, id: string) => el(name, [el('DatiAnagrafici', [el('IdFiscaleIVA', [el('IdPaese', id.slice(0, 2)), el('IdCodice', id.slice(2))])])]);
    const [header, ...bodies] = tree.children!;
    return { ...tree, children: [{ ...header!, children: [...header!.children!, party('CedentePrestatore', supplier), party('CessionarioCommittente', customer), ...(emitter ? [el('SoggettoEmittente', emitter)] : [])] }, ...bodies] };
  };
  const keyOf = (tree: XmlElement) => {
    const keys: InvoiceKey[] = [];
    codes(tree, { invoice_registered: (key: InvoiceKey) => { keys.push(key); return false; } });
    return keys[0];
  };

  it('keys 00404 on the customer for SoggettoEmittente CC and for TD16-TD20, TD22, TD23, TD28 and TD29 (Allegato A 1.10)', () => {
    const base = (type: string) => document([line('48000.00', { price: '480.00' })], [summary('48000.00', '10560.00')], { type, number: '5' });
    expect(keyOf(withParties(base('TD01'), 'IT20150261996', 'IT73635221994'))).toMatchObject({ supplier: 'IT20150261996', credit_note: false });
    expect(keyOf(withParties(base('TD01'), 'IT20150261996', 'IT73635221994', 'CC'))).toMatchObject({ supplier: 'IT73635221994' });
    for (const type of ['TD16', 'TD17', 'TD18', 'TD19', 'TD20', 'TD22', 'TD23', 'TD28', 'TD29']) expect(keyOf(withParties(base(type), 'US123456789', 'IT73635221994'))?.supplier, type).toBe('IT73635221994');
    expect(keyOf(withParties(base('TD04'), 'IT20150261996', 'IT73635221994'))).toMatchObject({ supplier: 'IT20150261996', credit_note: true });
  });

  it('applies Art73 as the Elenco controlli does: by date only when both documents have Art73 = SI', () => {
    const batch = (art73: [string | undefined, string | undefined], dates: [string, string]) => {
      const bodies = [0, 1].map(i => document([line('100.00', { price: '1.00' })], [summary('100.00', '22.00')], { number: '7', date: dates[i]!, ...(art73[i] ? { art73: art73[i] } : {}) }).children![1]!);
      const base = document([], []);
      return { ...base, children: [base.children![0]!, ...bodies] };
    };
    expect(codes(batch(['SI', 'SI'], ['2026-11-01', '2026-11-02']))).toEqual([]);
    expect(codes(batch(['SI', 'SI'], ['2026-11-01', '2026-11-01']))).toEqual(['00409']);
    expect(codes(batch(['SI', undefined], ['2026-11-01', '2026-11-02']))).toEqual(['00409']);
    expect(codes(batch([undefined, 'SI'], ['2026-11-01', '2026-11-02']))).toEqual(['00409']);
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

describe('simplified invoices (FSM10)', () => {
  const fsm = fixture('fsm/rf19-over-400.xml');
  const body = /  <FatturaElettronicaBody>[\s\S]*<\/FatturaElettronicaBody>\n/.exec(fsm)![0];
  const fsmCodes = async (xml: string) => validateL1(await parseXml(xml), { reception_date: '2026-12-31' }).map(issue => issue.code);
  const corrected = (date: string) => body.replace('    </DatiGenerali>', `      <DatiFatturaRettificata>\n        <NumeroFR>S-0</NumeroFR>\n        <DataFR>${date}</DataFR>\n        <ElementiRettificati>Importo</ElementiRettificati>\n      </DatiFatturaRettificata>\n    </DatiGenerali>`);

  it('lets a TD08 credit note share number and year with a TD07 in a batch, never with another TD08', async () => {
    const batch = (second: string) => fsm.replace(body, body + body.replace('<TipoDocumento>TD07</TipoDocumento>', `<TipoDocumento>${second}</TipoDocumento>`));
    expect(await fsmCodes(batch('TD08'))).toEqual([]);
    expect(await fsmCodes(batch('TD07'))).toEqual(['00409']);
    expect(await fsmCodes(batch('TD08').replace('<TipoDocumento>TD07</TipoDocumento>', '<TipoDocumento>TD08</TipoDocumento>'))).toEqual(['00409']);
  });

  it('checks 00418 against DataFR, and exempts RF19, RF20 and a correction from the 400 euro ceiling (00460)', async () => {
    expect(await fsmCodes(fsm.replace(body, corrected('2026-12-15')))).toEqual(['00418']);
    expect(await fsmCodes(fsm.replace(body, corrected('2026-11-15')))).toEqual([]);
    expect(await fsmCodes(fsm.replace('<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF01</RegimeFiscale>'))).toEqual(['00460']);
    expect(await fsmCodes(fsm.replace('<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF20</RegimeFiscale>'))).toEqual([]);
    expect(await fsmCodes(fsm.replace('<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF01</RegimeFiscale>').replace(body, corrected('2026-11-15')))).toEqual([]);
  });
});

describe('exemptions and identifiers as written', () => {
  const l1Codes = async (xml: string) => [...new Set(validateL1(await parseXml(xml), { reception_date: '2026-12-31' }).map(issue => issue.code))].sort();

  it('allows Natura with a non-zero rate on TD16 lines and summaries (00401, 00430)', async () => {
    expect(await l1Codes(fixture('l1/00401.xml'))).toEqual(['00401', '00444']);
    expect(await l1Codes(fixture('l1/00401.xml').replace('<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD16</TipoDocumento>'))).toEqual(['00444']);
    expect(await l1Codes(fixture('l1/00430.xml'))).toEqual(['00430']);
    expect(await l1Codes(fixture('l1/00430.xml').replace('<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD16</TipoDocumento>'))).toEqual([]);
  });

  it('fails a valid identifier written with spaces or lower-case letters, as SdI looks up the literal value (L2)', async () => {
    const xml = fixture('golden/srl-22.xml');
    expect(await l1Codes(xml)).toEqual([]);
    const supplier = xml.replace(/(<CedentePrestatore>\s*<DatiAnagrafici>\s*<IdFiscaleIVA>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>)(\d{11})/, '$1  $2 ');
    expect(supplier).not.toBe(xml);
    const issues = validateL1(await parseXml(supplier), { reception_date: '2026-12-31' });
    expect(issues.map(issue => [issue.code, issue.params])).toEqual([['00301', { reason: 'not_normalized' }]]);
    const transmitter = fixture('golden/forfettario-1500.xml').replace(/(<IdTrasmittente>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>)([A-Z0-9]{16})/, (_m, head: string, code: string) => `${head} ${code.toLowerCase()}`);
    expect(await l1Codes(transmitter)).toEqual(['00300']);
    const customer = fixture('golden/forfettario-private.xml').replace(`<CodiceFiscale>${PRIVATE_TAX_CODE}</CodiceFiscale>`, `<CodiceFiscale>${PRIVATE_TAX_CODE.toLowerCase()}</CodiceFiscale>`);
    expect(await l1Codes(customer)).toEqual(['00306']);
  });

  it('never reports a second, arithmetic error for an amount the schema already refuses (no false 00422)', async () => {
    const xml = fixture('golden/srl-mixed-rates.xml');
    const broken = xml.replace(/(<NumeroLinea>2<\/NumeroLinea>[\s\S]*?<PrezzoTotale>)[^<]+/, '$112,34');
    expect(broken).not.toBe(xml);
    const report = await validateInvoiceXml(broken, { schemas: [...BOTH_SCHEMAS], reception_date: '2026-12-31' });
    expect([...new Set(report.issues.map(issue => issue.code))]).toEqual(['00200']);
  });

  it('reports only the reason of a bad file name, never the name (it carries the transmitter\'s codice fiscale)', () => {
    const [issue] = validateL1(el('p:FatturaElettronica', []), { file: { name: `IT${PRIVATE_TAX_CODE}_ABCDEF.xml` } });
    expect(issue).toMatchObject({ code: '00001', params: { reason: 'progressivo' } });
    expect(issue!.fatturapa_path).toBeUndefined();
    expect(JSON.stringify(issue)).not.toContain(PRIVATE_TAX_CODE);
  });
});

describe('resource use (SEC-05): L1 is linear in the file, including content the schema check skipped', () => {
  it('validates a 5 MB file with one schema error hiding thousands of lines and rates within a second or two', async () => {
    const xml = fixture('golden/srl-22.xml');
    const hidden = Array.from({ length: 70_000 }, (_, i) => `<DettaglioLinee><AliquotaIVA>${i % 100}.${String(i % 97).padStart(2, '0')}</AliquotaIVA></DettaglioLinee>`).join('');
    const big = xml.replace('    </DatiBeniServizi>', `${hidden}\n    </DatiBeniServizi>`);
    expect(big.length).toBeGreaterThan(4 * 1024 * 1024);
    expect(big.length).toBeLessThan(5 * 1024 * 1024);
    const started = performance.now();
    const report = await validateInvoiceXml(big, { schemas: ['fatturapa-1.2.4'], reception_date: '2026-12-31' });
    const elapsed = performance.now() - started;
    expect(report.valid).toBe(false);
    expect(elapsed).toBeLessThan(3000);
  });

  it('validates a batch of 24,000 hidden bodies without comparing every pair (00409)', async () => {
    const xml = fixture('golden/srl-22.xml');
    const bodies = Array.from({ length: 24_000 }, (_, i) => `<FatturaElettronicaBody><DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Data>2026-12-01</Data><Numero>${i % 23_999}</Numero></DatiGeneraliDocumento></DatiGenerali></FatturaElettronicaBody>`).join('');
    const big = xml.replace('</p:FatturaElettronica>', `<X/>${bodies}</p:FatturaElettronica>`);
    expect(big.length).toBeLessThan(5 * 1024 * 1024);
    const started = performance.now();
    const report = await validateInvoiceXml(big, { schemas: ['fatturapa-1.2.4'], reception_date: '2026-12-31' });
    expect(performance.now() - started).toBeLessThan(3000);
    // L1 ran over every hidden body: the one repeated number (0, in the first and the last hidden body) is found.
    expect(report.issues.filter(issue => issue.code === '00409')).toHaveLength(1);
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
      code: '00423', sdi_code: '00423', layer: 'L1', severity: 'error', fatturapa_path: '/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[1]/PrezzoTotale',
      params: { expected: '1200.00', found: '1200.02' }, source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf',
    });
    expect(issue!.message.it).toContain('Prezzo totale');
    expect(issue!.hint.en).toContain('Recompute');
  });
});
