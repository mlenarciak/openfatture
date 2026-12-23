import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURES_DIR } from '../scripts/gen-fixtures.js';
import { DOMAIN_ISSUES } from '@openfatture/domain';
import {
  ARUBA_TRANSMITTER, el, hasTestModeMarker, located, parseXml, prepareXml, renderInvoice, rewriteDatiTrasmissione, serializeXml, TEST_MODE_CAUSALE, TEST_MODE_MARKERS, textAt,
  TransmissionProfileError, validateInvoiceXml, type RenderInput, type XmlElement,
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

  it('renders one DatiRiepilogo per legal reference of the same rate and Natura, valid under both schemas and L1 (C3-6)', async () => {
    const summaries = (xml: string) => [...xml.matchAll(/<DatiRiepilogo>[\s\S]*?<\/DatiRiepilogo>/g)].map(([block]) => [/<Natura>([^<]*)/.exec(block)?.[1], /<ImponibileImporto>([^<]*)/.exec(block)![1], /<RiferimentoNormativo>([^<]*)/.exec(block)?.[1]]);
    const exempt = ok(render(golden('srl-exempt-references')));
    expect(summaries(exempt.xml)).toEqual([
      [undefined, '1000.00', undefined],
      ['N4', '125.00', 'Esente art. 10 c.1 n. 20 DPR 633/1972'],
      ['N4', '50.00', 'Esente art. 10 c.1 n. 18 DPR 633/1972'],
    ]);
    // Each block maps back to its own summary group.
    expect(exempt.pointers['/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DatiRiepilogo[3]/RiferimentoNormativo']).toEqual({ target: 'invoice', pointer: '/vat_summary/2/legal_reference' });
    // The cassa block (60.00 on both fees) is shared pro rata, 40.00 and 20.00: 00422 sums every 0.00 block.
    const cassa = ok(render(golden('professional-cassa-exempt-references')));
    expect(summaries(cassa.xml)).toEqual([['N4', '1040.00', 'Esente art. 10 c.1 n. 18 DPR 633/1972'], ['N4', '520.00', 'Esente art. 10 c.1 n. 20 DPR 633/1972']]);
    // The fees in the withholding base carry Ritenuta SI (Rappresentazione tabellare 2.2.1.13), between AliquotaIVA and Natura.
    expect([...cassa.xml.matchAll(/<AliquotaIVA>0\.00<\/AliquotaIVA>\s*<Ritenuta>SI<\/Ritenuta>\s*<Natura>N4<\/Natura>/g)]).toHaveLength(2);
    expect(cassa.pointers['/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[1]/Ritenuta']).toEqual({ target: 'invoice', pointer: '/lines/0/withholding' });
    expect(exempt.xml).not.toContain('<Ritenuta>');
    for (const { xml } of [exempt, cassa]) {
      const report = await validateInvoiceXml(xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY });
      expect(report.issues).toEqual([]);
      expect(report.valid).toBe(true);
    }
  });
});

describe('S.r.l. activities on a single RF01 issuer', () => {
  const regimePath = '/FatturaElettronica/FatturaElettronicaHeader/CedentePrestatore/DatiAnagrafici/RegimeFiscale';
  it.each([
    ['srl-advance', 'RF01', 'TD02', '129.74'],
    ['srl-travel-margin', 'RF11', 'TD01', '1247.47'],
    ['srl-travel-non-taxable', 'RF11', 'TD01', '922.85'],
    ['srl-travel-credit', 'RF11', 'TD04', '180.33'],
    ['srl-other-exempt', 'RF18', 'TD01', '122.45'],
  ] as const)('renders %s with its own regime, amount and correct test marker', (name, regime, type, total) => {
    const entry = golden(name);
    const live = ok(render(entry));
    const test = ok(render(entry, { mode: 'test' }));
    expect(live.xml).toContain(`<RegimeFiscale>${regime}</RegimeFiscale>`);
    expect(live.pointers[regimePath]).toEqual(regime === 'RF01' ? { target: 'issuer', pointer: '/tax_regime' } : { target: 'invoice', pointer: '/operation_regime' });
    expect(at(live.tree, ...BODY, 'TipoDocumento')).toBe(type);
    expect(at(live.tree, ...BODY, 'ImportoTotaleDocumento')).toBe(total);
    expect(hasTestModeMarker(live.tree)).toBe(false);
    expect(hasTestModeMarker(test.tree)).toBe(true);
    expect(at(test.tree, ...BODY, 'Causale')).toBe(TEST_MODE_CAUSALE);
    expect(entry.profile.tax_regime).toBe('RF01');
  });

  it('keeps legal references and related invoices, and emits one recharge only when due', () => {
    const margin = ok(render(golden('srl-travel-margin'))).xml;
    expect(margin).toContain('<Causale>Regime del margine - agenzie di viaggio</Causale>');
    expect(margin).toContain('<RiferimentoNormativo>Art. 74-ter DPR 633/1972</RiferimentoNormativo>');
    expect(margin).toContain('<ImponibileImporto>-18.45</ImponibileImporto>');
    expect(margin).not.toContain('DatiBollo');
    const travel = ok(render(golden('srl-travel-non-taxable'))).xml;
    expect(travel.match(/<ImportoBollo>2.00<\/ImportoBollo>/g)).toHaveLength(1);
    expect(travel.match(/<PrezzoTotale>2.00<\/PrezzoTotale>/g)).toHaveLength(1);
    expect(travel).toContain('<Natura>N3.6</Natura>');
    expect(travel).toContain('<Natura>N1</Natura>');
    const credit = ok(render(golden('srl-travel-credit'))).tree;
    expect(at(credit, 'FatturaElettronicaBody', 'DatiGenerali', 'DatiFattureCollegate', 'IdDocumento')).toBe('VI-1/2026');
    const insurance = ok(render(golden('srl-other-exempt'))).xml;
    expect(insurance).toContain('<TipoDato>NB1</TipoDato>');
    expect(insurance).toContain('<Causale>Operazione esente</Causale>');
    expect(insurance).not.toContain('DatiBollo');
  });

  it('accepts a user-classified N1 line whether or not its norm matches the recharge', () => {
    const entry = golden('srl-travel-non-taxable');
    for (const legal_reference of ['Esclusa art. 15 DPR 633/1972', 'Art. 15 c. 1 n. 3 DPR 633/1972']) {
      const additional = { description: 'Anticipazione di prova', unit_price: '5.00', vat: { rate: '0.00', nature: 'N1', legal_reference } };
      const input = { ...entry.input, lines: [...entry.input.lines as unknown[], additional] };
      const { xml } = ok(render({ ...entry, input }));
      expect(xml).toContain(`<RiferimentoNormativo>${legal_reference}</RiferimentoNormativo>`);
      expect(xml).toContain('<ImportoTotaleDocumento>927.85</ImportoTotaleDocumento>');
    }
  });

  it('refuses a revoked activity, forged effective regime, mismatched VAT, and duplicate recharge', () => {
    const entry = golden('srl-travel-non-taxable');
    const { invoice } = deriveCase(entry);
    const denied = (extra: Partial<RenderInput>, code = 'render.regime_mismatch') => {
      const result = render(entry, extra);
      expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.objectContaining({ code })]) });
      expect(result).not.toHaveProperty('xml');
    };
    denied({ issuer: srl() });
    denied({ invoice: { ...invoice, operation_regime: undefined } });
    denied({ invoice: { ...invoice, tax_regime: 'RF01' } });
    denied({ invoice: { ...invoice, lines: [{ ...invoice.lines[0]!, vat: { rate: '22.00' } }] } }, 'operation_regime.vat');
    denied({ invoice: { ...invoice, lines: [...invoice.lines, invoice.lines.at(-1)!] } });
    denied({ invoice: { ...invoice, notes: [] } });
    denied({ invoice: { ...invoice, vat_summary: [] } });
    denied({ invoice: { ...invoice, vat_summary: invoice.vat_summary.filter(group => group.nature !== 'N1') } });
    denied({ invoice: { ...invoice, vat_summary: invoice.vat_summary.map(group => ({ ...group, legal_reference: 'Norma diversa' })) } });
    denied({ invoice: { ...invoice, stamp_duty: { ...invoice.stamp_duty, virtual: false } } });
    denied({ invoice: { ...invoice, stamp_duty: { ...invoice.stamp_duty, applies: false } } });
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
    for (const number of ['ABC', '', ' 1', '1 ', 'N°1', '1'.repeat(21)]) expect(codes(renderInvoice({ invoice, issuer: srl(), number, mode: 'live' })), number).toEqual(['render.number_invalid']);
    expect(codes(renderInvoice({ invoice, issuer: forfettario(), number: '1', mode: 'live' }))).toEqual(['render.regime_mismatch']);
  });

  it('says why a number is refused: no digit is 00425, a bad length, charset or surrounding space is 00200', () => {
    const error = (number: string) => { const result = renderInvoice({ invoice, issuer: srl(), number, mode: 'live' }); return result.ok ? undefined : result.errors[0]; };
    expect(error('ABC')).toMatchObject({ params: { reason: 'no_digit' }, sdi_code: '00425', message: { en: 'The invoice number must contain at least one digit.' } });
    for (const number of ['1'.repeat(21), '1 ', ' 1', 'N°1']) expect(error(number), number).toMatchObject({ params: { reason: 'format' }, sdi_code: '00200' });
    expect(error('1 ')!.message.it).toContain('spazi all\'inizio o alla fine');
  });

  it('refuses an amount that does not fit its XSD type rather than emit it, without echoing the value', () => {
    const result = renderInvoice({ invoice: { ...invoice, totals: { ...invoice.totals, document_total: '123456789012.00' } }, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer, error.params])).toEqual([['render.value_out_of_range', '/totals/document_total', { type: 'amount2' }]]);
  });

  it('refuses a code outside its XSD pattern (CAP, Provincia, codice fiscale, recipient code) with the field\'s own message, never echoing it', () => {
    const customer = invoice.customer_details as Extract<typeof invoice.customer_details, { type: 'it_business' }>;
    const tampered = { ...invoice, customer_details: { ...customer, address: { ...customer.address, postal_code: '2012', province: 'Mi' } }, customer_tax_ids: { ...invoice.customer_tax_ids, tax_code: 'abc' }, delivery: { ...invoice.delivery, recipient_code: '00000' } };
    const result = renderInvoice({ invoice: tampered, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer, error.sdi_code])).toEqual([
      ['invalid_recipient_code', '/delivery/recipient_code', '00200'],
      ['invalid_tax_code', '/customer_tax_ids/tax_code', '00200'],
      ['invalid_postal_code', '/customer_details/address/postal_code', '00200'],
      ['invalid_province', '/customer_details/address/province', '00200'],
    ]);
    if (!result.ok) {
      for (const error of result.errors) expect(error.message, error.code).toEqual(DOMAIN_ISSUES[error.code as keyof typeof DOMAIN_ISSUES].message);
      expect(JSON.stringify(result.errors)).not.toMatch(/2012|"Mi"|abc|"00000"/);
    }
  });

  it('refuses an unknown mode instead of rendering an unmarked file (fail closed)', () => {
    for (const mode of ['TEST', 'sandbox', undefined]) {
      const result = renderInvoice({ invoice, issuer: srl(), number: '1', mode: mode as never });
      expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer]), String(mode)).toEqual([['render.mode_invalid', '/mode']]);
    }
  });

  it('leaves DatiPagamento out, with a warning, when the payment has no method', () => {
    const result = ok(renderInvoice({ invoice: { ...invoice, payment: { iban: 'IT60X0542811101000000123456', amount: '1878.80' } }, issuer: srl(), number: '1', mode: 'live' }));
    expect(result.xml).not.toContain('DatiPagamento');
    expect(result.warnings.map(warning => warning.code)).toEqual(['render.payment_omitted']);
  });
});

describe('test-mode marker (SEC-02)', () => {
  it('uses the text ADR-0005 and plan §2.1 fix', () => {
    expect(TEST_MODE_CAUSALE).toBe('DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI');
    expect(TEST_MODE_MARKERS[0]).toBe(TEST_MODE_CAUSALE);
  });

  it('puts the marker first in a test render and never in a live one, and points each Causale at its index', () => {
    const test = ok(render(golden('forfettario-1500'), { mode: 'test' }));
    const causali = (test.tree.children![1]!.children![0]!.children![0]!.children ?? []).filter(node => node.name === 'Causale').map(node => node.text);
    expect(causali[0]).toBe(TEST_MODE_CAUSALE);
    expect(TEST_MODE_CAUSALE.length).toBeLessThanOrEqual(200);
    expect(hasTestModeMarker(test.tree)).toBe(true);
    expect(hasTestModeMarker(ok(render(golden('forfettario-1500'), { mode: 'live' })).tree)).toBe(false);
    const causale = (index: number) => test.pointers[`/FatturaElettronica/FatturaElettronicaBody[1]/DatiGenerali/DatiGeneraliDocumento/Causale[${index}]`];
    expect(causale(1)).toEqual({ target: 'render', pointer: '/mode' });
    expect(causale(2)).toEqual({ target: 'invoice', pointer: '/notes/0/causale/0' });
    expect(causale(3)).toEqual({ target: 'invoice', pointer: '/notes/1/causale/0' });
  });

  it('is still found in the bytes a send would parse, and in every marker text ever written', async () => {
    const test = ok(render(golden('forfettario-1500'), { mode: 'test' }));
    expect(hasTestModeMarker(await parseXml(await prepareXml(test.xml, { kind: 'neutral' })))).toBe(true);
    expect(hasTestModeMarker(await parseXml(new TextEncoder().encode(test.xml)))).toBe(true);
    for (const marker of TEST_MODE_MARKERS) expect(hasTestModeMarker(el('Causale', ` ${marker} (copia)`)), marker).toBe(true);
    expect(hasTestModeMarker(el('Causale', 'Documento di prova interno'))).toBe(false);
  });

  it('never gets a live channel\'s transmitter: prepareXml and the renderer refuse aruba and self on a test file', async () => {
    const test = ok(render(golden('forfettario-1500'), { mode: 'test' }));
    for (const profile of [{ kind: 'aruba', progressivo_invio: 'A1' }, { kind: 'self', transmitter_tax_code: forfettario().identity.tax_code, progressivo_invio: 'A1' }] as const) {
      await expect(prepareXml(test.xml, profile), profile.kind).rejects.toMatchObject({ name: 'TransmissionProfileError', reason: 'test_mode' });
      const result = render(golden('forfettario-1500'), { mode: 'test', transmission: profile });
      expect(result.ok ? [] : result.errors.map(error => [error.code, error.params]), profile.kind).toEqual([['render.transmission_invalid', { reason: 'test_mode' }]]);
    }
    expect(() => rewriteDatiTrasmissione(test.tree, { kind: 'aruba', progressivo_invio: 'A1' })).toThrow(TransmissionProfileError);
  });
});

describe('document-level AltriDatiGestionali', () => {
  const intento = { type: 'INTENTO', text: '08060120341234567-000001', date: '2026-11-01' as const };

  it('puts INTENTO on every N3.5 line, where SdI reads it, and the other types on line 1', () => {
    const { tree, pointers } = ok(render(golden('srl-intento')));
    const lines = located(tree);
    const extras = (index: number) => (((lines.node.children![1]!.children![1]!.children ?? []).filter(node => node.name === 'DettaglioLinee')[index]!.children ?? [])
      .filter(node => node.name === 'AltriDatiGestionali').map(node => node.children![0]!.text));
    expect(extras(0)).toEqual(['NOTE']);
    expect(extras(1)).toEqual(['INTENTO']);
    expect(pointers['/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[2]/AltriDatiGestionali[1]/RiferimentoTesto']).toEqual({ target: 'invoice', pointer: '/altri_dati_gestionali/0/text' });
  });

  it('refuses INTENTO without an N3.5 line rather than misplace it', () => {
    const { invoice } = deriveCase(golden('srl-22'));
    const result = renderInvoice({ invoice: { ...invoice, altri_dati_gestionali: [intento] }, issuer: srl(), number: '1', mode: 'live' });
    expect(result.ok ? [] : result.errors.map(error => [error.code, error.pointer, error.params])).toEqual([['render.altri_dati_line_specific', '/altri_dati_gestionali/0/type', { type: 'INTENTO', nature: 'N3.5' }]]);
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

  it('refuses an invalid transmitter or progressive, pointing at the field to fix', () => {
    const errors = (result: ReturnType<typeof renderInvoice>) => (result.ok ? [] : result.errors.map(error => [error.code, error.target, error.pointer, error.params, error.sdi_code]));
    expect(errors(render(golden('srl-22'), { transmission: { kind: 'self', transmitter_tax_code: 'XXXXXX00X00X000X', progressivo_invio: '1' } }))).toEqual([['render.transmission_invalid', 'render', '/transmission/transmitter_tax_code', { reason: 'transmitter_tax_code' }, '00300']]);
    const long = render(golden('srl-22'), { transmission: { kind: 'aruba', progressivo_invio: 'TOO-LONG-123' } });
    expect(errors(long)).toEqual([['render.transmission_invalid', 'render', '/transmission/progressivo_invio', { reason: 'progressivo_invio' }, '00200']]);
    if (!long.ok) expect(long.errors[0]!.message.en).toBe('ProgressivoInvio must be 1 to 10 characters without spaces.');
    // Under the default neutral profile, a bad issuer codice fiscale points at the profile, not at an absent transmission input.
    const { invoice } = deriveCase(golden('srl-22'));
    const issuer = { ...srl(), identity: { ...srl().identity, tax_code: '12345678901' } };
    expect(errors(renderInvoice({ invoice, issuer, number: '1', mode: 'live' }))).toEqual([['render.transmission_invalid', 'issuer', '/identity/tax_code', { reason: 'issuer_tax_code' }, '00302']]);
  });

  it('emits a codice fiscale exactly as given: one with spaces or lower case is refused, never normalised', async () => {
    const taxCode = forfettario().identity.tax_code;
    expect(taxCode).toMatch(/^[A-Z0-9]{16}$/);
    const canonical = ok(render(golden('forfettario-1500'))).xml;
    for (const variant of [` ${taxCode} `, taxCode.toLowerCase(), `${taxCode} `]) {
      expect(render(golden('forfettario-1500'), { transmission: { kind: 'self', transmitter_tax_code: variant, progressivo_invio: '1' } }).ok, JSON.stringify(variant)).toBe(false);
      await expect(prepareXml(canonical, { kind: 'self', transmitter_tax_code: variant, progressivo_invio: '1' })).rejects.toMatchObject({ reason: 'transmitter_tax_code' });
    }
    expect(await prepareXml(canonical, { kind: 'self', transmitter_tax_code: taxCode, progressivo_invio: '1' })).toContain(`<IdCodice>${taxCode}</IdCodice>`);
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
