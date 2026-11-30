import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURES_DIR } from '../scripts/gen-fixtures.js';
import {
  ARUBA_TRANSMITTER, hasTestModeMarker, located, parseXml, prepareXml, renderInvoice, rewriteDatiTrasmissione, serializeXml, TEST_MODE_CAUSALE, textAt, validateInvoiceXml,
  type RenderInput, type XmlElement,
} from '../src/index.js';
import { deriveCase, forfettario, GOLDEN_CASES, srl, TODAY, type GoldenCase } from './fixtures/cases.js';

const golden = (name: string) => GOLDEN_CASES.find(entry => entry.name === name)!;
function render(entry: GoldenCase, extra: Partial<RenderInput> = {}) {
  const { invoice } = deriveCase(entry);
  return renderInvoice({ invoice, issuer: entry.profile, number: entry.number, mode: entry.mode ?? 'live', ...(entry.transmission ? { transmission: entry.transmission } : {}), ...extra });
}
const ok = (result: ReturnType<typeof renderInvoice>) => {
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result;
};
const at = (tree: XmlElement, ...names: string[]) => textAt(located(tree), ...names);
const BODY = ['FatturaElettronicaBody', 'DatiGenerali', 'DatiGeneraliDocumento'];

describe('renderInvoice: the PR-09 golden cases', () => {
  it('renders the forfettario case: RF19, N2.2, TC22 cassa, BolloVirtuale, the two diciture and the riepilogo of 1,562.00', () => {
    const { tree, xml } = ok(render(golden('forfettario-1500')));
    expect(tree.attributes).toEqual({ 'xmlns:p': 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2', versione: 'FPR12', SistemaEmittente: 'OPENFATT' });
    expect(at(tree, 'FatturaElettronicaHeader', 'CedentePrestatore', 'DatiAnagrafici', 'RegimeFiscale')).toBe('RF19');
    expect(at(tree, ...BODY, 'DatiBollo', 'ImportoBollo')).toBe('2.00');
    expect(at(tree, ...BODY, 'DatiCassaPrevidenziale', 'TipoCassa')).toBe('TC22');
    expect(at(tree, ...BODY, 'DatiCassaPrevidenziale', 'ImportoContributoCassa')).toBe('60.00');
    expect(at(tree, ...BODY, 'ImportoTotaleDocumento')).toBe('1562.00');
    expect(at(tree, 'FatturaElettronicaBody', 'DatiBeniServizi', 'DatiRiepilogo', 'ImponibileImporto')).toBe('1562.00');
    expect(xml).toContain('<Causale>Operazione effettuata in regime forfettario');
    expect(xml).not.toContain('ContattiTrasmittente');
    expect(xml).toBe(readFileSync(path.join(FIXTURES_DIR, 'golden/forfettario-1500.xml'), 'utf8'));
  });

  it('renders the SRL case with 22% VAT: total 1,878.80', () => {
    const { tree } = ok(render(golden('srl-22')));
    expect(at(tree, ...BODY, 'ImportoTotaleDocumento')).toBe('1878.80');
    expect(at(tree, 'FatturaElettronicaBody', 'DatiBeniServizi', 'DatiRiepilogo', 'Imposta')).toBe('338.80');
    expect(at(tree, 'FatturaElettronicaHeader', 'CedentePrestatore', 'IscrizioneREA', 'StatoLiquidazione')).toBe('LN');
  });

  it('renders a negative line with a negative PrezzoUnitario and PrezzoTotale, and positive totals', () => {
    const { xml } = ok(render(golden('forfettario-advance-deduction')));
    expect(xml).toContain('<PrezzoUnitario>-500.00</PrezzoUnitario>');
    expect(xml).toContain('<PrezzoTotale>-500.00</PrezzoTotale>');
    expect(xml).toContain('<ImportoTotaleDocumento>1562.00</ImportoTotaleDocumento>');
  });

  it('renders a credit note as TD04 with DatiFattureCollegate', () => {
    const { tree } = ok(render(golden('credit-note')));
    expect(at(tree, ...BODY, 'TipoDocumento')).toBe('TD04');
    expect(at(tree, 'FatturaElettronicaBody', 'DatiGenerali', 'DatiFattureCollegate', 'IdDocumento')).toBe('12');
  });

  it('renders a foreign customer with XXXXXXX, CAP 00000 and no Provincia, and a private one with CodiceFiscale only', () => {
    const foreign = ok(render(golden('srl-foreign-business'))).tree;
    expect(at(foreign, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'CodiceDestinatario')).toBe('XXXXXXX');
    expect(at(foreign, 'FatturaElettronicaHeader', 'CessionarioCommittente', 'Sede', 'CAP')).toBe('00000');
    expect(at(foreign, 'FatturaElettronicaHeader', 'CessionarioCommittente', 'Sede', 'Provincia')).toBeUndefined();
    const person = ok(render(golden('forfettario-private'))).tree;
    expect(at(person, 'FatturaElettronicaHeader', 'CessionarioCommittente', 'DatiAnagrafici', 'IdFiscaleIVA', 'IdCodice')).toBeUndefined();
    expect(at(person, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'CodiceDestinatario')).toBe('0000000');
  });
});

describe('the repo-map probe cases are sanitised or refused with a pointer, never emitted invalid', () => {
  it('sanitises L’Officina, € and the en dash, and reports each change for the preview', async () => {
    const result = ok(render(golden('srl-full')));
    expect(result.xml).toContain("<Denominazione>L'Officina S.r.l.</Denominazione>");
    expect(result.xml).toContain('<Descrizione>Canone mensile 100 EUR incluso - novembre</Descrizione>');
    expect(result.changes).toContainEqual(expect.objectContaining({ target: 'invoice', pointer: '/customer_details/name', original: '’', replacement: "'", fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione' }));
    expect(result.changes).toContainEqual(expect.objectContaining({ pointer: '/lines/0/description', original: '€', replacement: 'EUR', reason: 'currency' }));
    expect(result.changes).toContainEqual(expect.objectContaining({ pointer: '/lines/0/description', original: '–', replacement: '-' }));
    expect((await validateInvoiceXml(result.xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY })).valid).toBe(true);
  });

  it('refuses a 64-character street and an 81-character name with pointers (bypassing the schemas that already refuse them)', () => {
    const { invoice } = deriveCase(golden('srl-22'));
    const customer = invoice.customer_details as Extract<typeof invoice.customer_details, { type: 'it_business' }>;
    const tampered = { ...invoice, customer_details: { ...customer, name: 'N'.repeat(81), address: { ...customer.address, street: 'S'.repeat(64) } } };
    const result = renderInvoice({ invoice: tampered, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.target, error.pointer, error.fatturapa_path, error.sdi_code])).toEqual([
      ['text_too_long', 'invoice', '/customer_details/name', '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione', '00200'],
      ['text_too_long', 'invoice', '/customer_details/address/street', '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/Sede/Indirizzo', '00200'],
    ]);
    if (!result.ok) expect(result.errors[0]!.message.it).toContain('troppo lungo');
  });

  it('refuses an issuer name the sanitiser cannot fit, pointing into the profile', () => {
    const { invoice } = deriveCase(golden('srl-22'));
    const issuer = { ...srl(), identity: { ...srl().identity, name: { denomination: 'Ω'.repeat(3) } } };
    const result = renderInvoice({ invoice, issuer, number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.target, error.pointer])).toEqual([['text_unmappable', 'issuer', '/identity/name/denomination'], ['text_empty', 'issuer', '/identity/name/denomination']]);
  });
});

describe('renderInvoice: refusals and warnings', () => {
  const { invoice } = deriveCase(golden('srl-22'));
  const codes = (result: ReturnType<typeof renderInvoice>) => (result.ok ? [] : result.errors.map(error => error.code));

  it('refuses a paper_health document, a public administration, overrides, a bad number and a regime mismatch', () => {
    expect(codes(renderInvoice({ invoice: { ...invoice, sdi_blocked: true, document_channel: 'paper_health' }, issuer: srl(), number: '1', mode: 'live' }))).toEqual(['render.sdi_blocked']);
    const pa = { type: 'public_administration' as const, name: 'Comune Sandbox', tax_code: '00000000001', office_code: 'UFABCD', address: { street: 'Piazza di Prova', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' as const } };
    expect(codes(renderInvoice({ invoice: { ...invoice, customer_details: pa }, issuer: srl(), number: '1', mode: 'live' }))).toContain('render.public_administration');
    expect(codes(renderInvoice({ invoice: { ...invoice, fatturapa_overrides: { DatiDDT: {} } }, issuer: srl(), number: '1', mode: 'live' }))).toEqual(['render.overrides_pending']);
    for (const number of ['ABC', '', ' 1', 'N°1', '1'.repeat(21)]) expect(codes(renderInvoice({ invoice, issuer: srl(), number, mode: 'live' })), number).toEqual(['render.number_invalid']);
    expect(codes(renderInvoice({ invoice, issuer: forfettario(), number: '1', mode: 'live' }))).toEqual(['render.regime_mismatch']);
  });

  it('refuses an amount that does not fit its XSD type rather than emit it', () => {
    const result = renderInvoice({ invoice: { ...invoice, totals: { ...invoice.totals, document_total: '123456789012.00' } }, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer])).toEqual([['render.value_out_of_range', '/totals/document_total']]);
  });

  it('refuses a code outside its XSD pattern (CAP, Provincia, codice fiscale, recipient code) rather than emit it', () => {
    const customer = invoice.customer_details as Extract<typeof invoice.customer_details, { type: 'it_business' }>;
    const tampered = { ...invoice, customer_details: { ...customer, address: { ...customer.address, postal_code: '2012', province: 'Mi' } }, customer_tax_ids: { ...invoice.customer_tax_ids, tax_code: 'abc' }, delivery: { ...invoice.delivery, recipient_code: '00000' } };
    const result = renderInvoice({ invoice: tampered, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer])).toEqual([
      ['render.value_out_of_range', '/delivery/recipient_code'],
      ['render.value_out_of_range', '/customer_tax_ids/tax_code'],
      ['render.value_out_of_range', '/customer_details/address/postal_code'],
      ['render.value_out_of_range', '/customer_details/address/province'],
    ]);
  });

  it('leaves DatiPagamento out, with a warning, when the payment has no method', () => {
    const result = ok(renderInvoice({ invoice: { ...invoice, payment: { iban: 'IT60X0542811101000000123456', amount: '1878.80' } }, issuer: srl(), number: '1', mode: 'live' }));
    expect(result.xml).not.toContain('DatiPagamento');
    expect(result.warnings.map(warning => warning.code)).toEqual(['render.payment_omitted']);
  });
});

describe('test-mode marker (SEC-02)', () => {
  it('puts the marker first in a test render and never in a live one', () => {
    const test = ok(render(golden('forfettario-1500'), { mode: 'test' }));
    const causali = (test.tree.children![1]!.children![0]!.children![0]!.children ?? []).filter(node => node.name === 'Causale').map(node => node.text);
    expect(causali[0]).toBe(TEST_MODE_CAUSALE);
    expect(TEST_MODE_CAUSALE.length).toBeLessThanOrEqual(200);
    expect(hasTestModeMarker(test.tree)).toBe(true);
    expect(hasTestModeMarker(ok(render(golden('forfettario-1500'), { mode: 'live' })).tree)).toBe(false);
  });
});

describe('transmission profiles and the DatiTrasmissione rewrite', () => {
  it('uses the issuer codice fiscale and the number\'s letters and digits in the neutral profile', () => {
    const { tree } = ok(render(golden('srl-22')));
    expect(at(tree, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'IdTrasmittente', 'IdCodice')).toBe(srl().identity.tax_code);
    expect(at(tree, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'ProgressivoInvio')).toBe('FV122026');
  });

  it('writes Aruba as transmitter, never the tenant\'s contacts', () => {
    const { tree, xml } = ok(render(golden('forfettario-aruba')));
    expect(at(tree, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'IdTrasmittente', 'IdCodice')).toBe(ARUBA_TRANSMITTER.id);
    expect(at(tree, 'FatturaElettronicaHeader', 'DatiTrasmissione', 'ProgressivoInvio')).toBe('OF0000013');
    expect(xml).not.toContain('ContattiTrasmittente');
  });

  it('refuses an invalid transmitter or progressive with a pointer', () => {
    const result = render(golden('srl-22'), { transmission: { kind: 'self', transmitter_tax_code: 'XXXXXX00X00X000X', progressivo_invio: '1' } });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer, error.params])).toEqual([['render.transmission_invalid', '/transmission', { reason: 'transmitter_tax_code' }]]);
    expect(render(golden('srl-22'), { transmission: { kind: 'aruba', progressivo_invio: 'TOO-LONG-123' } }).ok).toBe(false);
  });

  it('prepare() rewrites only IdTrasmittente and ProgressivoInvio, drops ContattiTrasmittente, and keeps every other byte', async () => {
    const canonical = ok(render(golden('forfettario-pec'))).xml;
    expect(serializeXml(await parseXml(canonical))).toBe(canonical);
    const prepared = await prepareXml(canonical, { kind: 'aruba', progressivo_invio: 'A1B2C3' });
    const expected = canonical.replace(/<IdCodice>[A-Z0-9]{16}<\/IdCodice>\n {6}<\/IdTrasmittente>\n {6}<ProgressivoInvio>11</, `<IdCodice>${ARUBA_TRANSMITTER.id}</IdCodice>\n      </IdTrasmittente>\n      <ProgressivoInvio>A1B2C3<`);
    expect(expected).not.toBe(canonical);
    expect(prepared).toBe(expected);
    expect(prepared).toContain('<PECDestinatario>fatture@pec.sandbox.invalid</PECDestinatario>');
    // A canonical file someone edited to carry contacts loses them.
    const withContacts = canonical.replace('<FormatoTrasmissione>', '<ContattiTrasmittente>\n        <Email>tenant@example.com</Email>\n      </ContattiTrasmittente>\n      <FormatoTrasmissione>');
    const tree = rewriteDatiTrasmissione(await parseXml(withContacts), { kind: 'self', transmitter_tax_code: srl().identity.tax_code, progressivo_invio: '00042' });
    expect(serializeXml(tree)).not.toContain('ContattiTrasmittente');
    expect(textAt(located(tree), 'FatturaElettronicaHeader', 'DatiTrasmissione', 'ProgressivoInvio')).toBe('00042');
  });
});
