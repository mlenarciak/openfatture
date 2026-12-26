import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { renderInvoice } from '@openfatture/fatturapa/render';
import { deliveryCase, deriveCase, GOLDEN_CASES, type GoldenCase } from '../../../packages/fatturapa/test/fixtures/cases.js';
import { handle } from '../src/handler.js';
import type { PdfRequest } from '../src/contract.js';

const make = (entry: GoldenCase, mode = entry.mode ?? 'live') => {
  const { invoice } = deriveCase(entry);
  const number = entry.number;
  const xml = renderInvoice({ invoice, issuer: entry.profile, number, mode, transmission: entry.transmission });
  if (!xml.ok) throw new Error('Bad fixture ' + entry.name);
  return { op: 'pdf', locale: 'it', updated: '2026-12-10T12:15:00Z', invoice, xml: xml.xml, mode, status: 'delivered', number } as const;
};
const named = (name: string) => GOLDEN_CASES.find(e => e.name === name)!;
async function pdf(input: PdfRequest) {
  const response = await handle(input);
  if (!response.ok || response.op !== 'pdf') throw new Error('Missing PDF');
  const bytes = Buffer.from(response.base64, 'base64');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(bytes.subarray(-12).toString().trimEnd()).toMatch(/%%EOF$/);
  expect(bytes.toString('latin1')).not.toMatch(/\/(?:URI|JavaScript|Launch|EmbeddedFile)\b/);
  return bytes;
}
async function pages(request: PdfRequest) {
  const input = await pdf(request);
  return execFileSync('pdftotext', ['-layout', '-', '-'], { input, encoding: 'utf8' }).trim().split('\f').map(page => page.replace(/\s+/gu, ' '));
}

describe('printable invoice copies', () => {
  it.each(GOLDEN_CASES)('renders the saved $name, including original party data', async entry => {
    await pdf(make(entry));
  });
  it('refuses mismatched XML, a cross-mode render, a draft with a number, and an invoice without its frozen header', async () => {
    const input = make(named('srl-22'));
    for (const change of [{ number: '999' }, { mode: 'test' }, { xml: make(named('credit-note')).xml }]) {
      await expect(handle({ ...input, ...change })).rejects.toThrow('Inconsistent canonical PDF source');
    }
    for (const change of [{ status: 'draft', issuer: named('srl-22').profile }, { xml: undefined }, { issuer: {} }]) {
      expect(await handle({ ...input, ...change })).toMatchObject({ ok: false, error: 'invalid_request' });
    }
  });
  it('rejects mixed commercial, draft and numbered sources and invalid quote terms', async () => {
    const source = named('srl-22');
    const { xml, number, ...base } = make(source);
    const quote = { reference: 'OFF/01', valid_until: '2027-01-15', quote_sha256: 'a'.repeat(64) };
    const input = { ...base, status: 'quote', issuer: source.profile, quote } as const;
    for (const change of [{ xml }, { number }, { quote: undefined }, { issuer: undefined }, { status: 'draft' },
      { quote: { ...quote, reference: 'unsafe\nvalue' } }, { quote: { ...quote, valid_until: '2020-01-01' } },
      { invoice: make(named('credit-note')).invoice }, { quote: { ...quote, quote_sha256: 'abc' } }]) {
      expect(await handle({ ...input, ...change })).toMatchObject({ ok: false, error: 'invalid_request' });
    }
    expect(await handle({ ...make(source), quote })).toMatchObject({ ok: false, error: 'invalid_request' });
    expect((await pdf(input)).equals(await pdf(input))).toBe(true);
  });
  it('keeps the same content address on repeated reads of a fixed revision', async () => {
    const input = make(named('forfettario-1500'));
    expect((await pdf(input)).equals(await pdf(input))).toBe(true);
  });

  // Exercise an independent PDF reader in CI. A minimal developer install can run the rest without Poppler.
  describe.runIf(process.env.CI === 'true' || spawnSync('pdftotext', ['-v']).status === 0)('extracted page content', () => {
    it('prints the DDT partition in both languages', async () => {
      const row = make(deliveryCase());
      for (const locale of ['it', 'en'] as const) {
        const printed = (await pages({ ...row, locale })).join(' ');
        const label = locale === 'it' ? 'DDT n. ' : 'DDT no. ';
        expect(printed).toContain(label + 'DDT & 61');
        expect(printed).toContain(label + 'DDT/62');
        expect(printed).toContain((locale === 'it' ? 'righe ' : 'lines ') + '1, 2');
        expect(printed).toContain((locale === 'it' ? 'riga ' : 'line ') + '3');
      }
    });

    it('distinguishes commercial terms from a payment request and carries the validity on every page', async () => {
      const source = named('srl-full');
      const { updated, invoice, op } = make(source);
      const quote = { reference: 'OFF-2026/01', valid_until: '2027-01-15', quote_sha256: 'e'.repeat(64) };
      const input = { updated, invoice, op, status: 'quote', issuer: source.profile, quote } as const;
      const english = (await pages({ ...input, locale: 'en', mode: 'live' })).join(' ');
      for (const value of ['Quote', 'Valid through 15 Jan 2027', 'No payment requested', 'Net quote', quote.reference, quote.quote_sha256]) {
        expect(english).toContain(value);
      }
      expect(english).not.toMatch(/IBAN|Amount due|Courtesy copy|Pro forma|TD01|Delivered|Agenzia/);
      const long = { ...invoice, lines: Array.from({ length: 60 }, () => invoice.lines[0]!) };
      const italian = await pages({ ...input, invoice: long, locale: 'it', mode: 'test' });
      expect(italian.length).toBeGreaterThan(1);
      for (const page of italian) {
        expect(page).toContain('TEST – documento non valido ai fini fiscali');
        expect(page).toContain('Preventivo');
        expect(page).toContain('Valido fino al 15/01/2027');
        expect(page).not.toMatch(/IBAN|Da pagare|Consegnata/);
      }
    });
    it('prints the full SRL payment, dated terms, totals and status in English', async () => {
      const input = make(named('srl-full'));
      const contents = (await pages({ ...input, locale: 'en', status: 'submitted' })).join(' ');
      for (const item of ['Courtesy copy', 'Awaiting SdI outcome', 'Invoice', 'VAT ID', input.number,
        '31 Dec 2026', input.invoice.payment!.iban!, 'TP02', 'PO-2026-77', 'Riferimento interno sandbox', 'Amount due', 'Issuance not confirmed']) expect(contents).toContain(item);
      expect(contents).not.toContain('Delivered');
    });
    it('distinguishes a credit note, a rejected document, a stamp paid by the issuer and one recharged', async () => {
      const credit = (await pages(make(named('credit-note')))).join(' ');
      for (const item of ['Nota di credito', 'A credito', 'Documento collegato']) expect(credit).toContain(item);
      const rejected = (await pages({ ...make(named('forfettario-1500-absorb')), status: 'rejected' })).join(' ');
      for (const item of ['a carico del fornitore', 'Scartata dallo SdI', 'Documento non emesso']) expect(rejected).toContain(item);
      const charged = (await pages(make(named('forfettario-1500')))).join(' ');
      for (const item of ['1.562,00 €', 'Bollo addebitato', '2,00 €', 'inclusa nel totale', 'TC22', 'N2.2']) expect(charged).toContain(item);
    });
    it('prints a personal recipient reminder only on an issued document and never numbers a pro forma', async () => {
      const input = make(named('forfettario-private'));
      expect((await pages(input)).join(' ')).toContain('Agenzia delle Entrate');
      const draft = (await pages({ op: 'pdf', updated: input.updated, mode: 'live', status: 'draft', issuer: named('forfettario-private').profile,
        invoice: input.invoice, locale: 'it' })).join(' ');
      expect(draft).toContain('Bozza senza numero');
      expect(draft).not.toMatch(/NUMERO|Agenzia delle Entrate|Consegnata/);
    });
    it('retains the last line, notes and totals, and labels every page of a long test invoice', async () => {
      const source = named('srl-22');
      const lines = Array.from({ length: 60 }, (_, i) => ({ description: 'Intervento ' + (i + 1) + ' di manutenzione e assistenza', unit_price: '5.00' }));
      lines[0].description = 'A'.repeat(980) + ' Coda lunga';
      const text = await pages(make({ ...source, input: { ...source.input, lines, notes: ['Fine incarico https://example.invalid/'] } }, 'test'));
      expect(text.length).toBeGreaterThan(2);
      text.forEach((s, i) => {
        expect(s).toContain('TEST – documento non valido ai fini fiscali');
        expect(s).toContain('Pagina ' + (i + 1) + ' / ' + text.length);
      });
      for (const item of ['Coda lunga', 'Intervento 60', 'Fine incarico', '366,00 €']) expect(text.join(' ')).toContain(item);
    });
  });
});
