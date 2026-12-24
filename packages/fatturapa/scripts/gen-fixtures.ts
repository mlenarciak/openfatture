/**
 * Generates the FatturaPA fixtures of PR-13 (plan §8.2, "the CI oracle"):
 *
 *   test/fixtures/golden/<case>.xml   the golden renders (derive → render), valid under XSD 1.2.3 and 1.2.4
 *   test/fixtures/l1/<code>.xml       one hand-made bad file per covered SdI code, each a golden file plus one mutation
 *   test/fixtures/schema/*.xml        files where the schemas disagree (RF21) or the raw probe text breaks the XSD
 *   test/fixtures/fsm/*.xml           simplified invoices (FSM10), for 00460
 *   test/fixtures/manifest.json       the declared verdict of each schema and the SdI codes each file must raise
 *
 *   npm run fixtures:gen -w @openfatture/fatturapa     write the files
 *   npm run fixtures:check -w @openfatture/fatturapa   exit 1 when the committed files differ
 *
 * The unit tests (`test/fixtures.test.ts`) and `tests/integration/test_fatturapa_oracle.py` (Python lxml
 * through scripts/sdi-preflight.py) both check every file against the manifest, so the WASM validator and
 * lxml must agree on every fixture. Nothing here touches the network.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { foreignExamples } from '../test/fixtures/self-invoices.js';
import { renderSelfInvoiceExample } from '../src/self-invoice.js';
import { renderInvoice } from '../src/render.js';
import { BOTH, deriveCase, GOLDEN_CASES, NEITHER, TODAY, type FixtureExpectation } from '../test/fixtures/cases.js';

export const FIXTURES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures');

/** Replaces `search` once; a mutation that does not apply is a bug in the fixture, not a silent no-op. */
function replace(xml: string, search: string | RegExp, replacement: string | ((...args: string[]) => string)): string {
  const next = xml.replace(search, replacement as string);
  if (next === xml) throw new Error(`Fixture mutation did not apply: ${String(search)}`);
  return next;
}
const replaceEvery = (xml: string, search: string, replacement: string) => {
  if (!xml.includes(search)) throw new Error(`Fixture mutation did not apply: ${search}`);
  return xml.split(search).join(replacement);
};
/** Replaces the first `search` after `anchor`. */
const replaceAfter = (xml: string, anchor: string, search: string, replacement: string) => {
  const start = xml.indexOf(anchor);
  if (start < 0) throw new Error(`Fixture anchor not found: ${anchor}`);
  return xml.slice(0, start) + replace(xml.slice(start), search, replacement);
};
const badVat = (vat: string) => vat.slice(0, 10) + String((Number(vat[10]) + 1) % 10);
const badTaxCode = (code: string) => code.slice(0, 15) + (code[15] === 'A' ? 'B' : 'A');
const text = (xml: string, element: string, anchor = '') => {
  const match = new RegExp(`<${element}>([^<]*)</${element}>`).exec(anchor ? xml.slice(xml.indexOf(anchor)) : xml);
  if (!match) throw new Error(`No ${element} after ${anchor}`);
  return match[1]!;
};

const other = createSyntheticIdentifiers(1302);
const REPRESENTATIVE_VAT = other.partitaIva();
const representative = (vat: string, taxCode?: string) => [
  '    <RappresentanteFiscale>', '      <DatiAnagrafici>', '        <IdFiscaleIVA>', '          <IdPaese>IT</IdPaese>', `          <IdCodice>${vat}</IdCodice>`, '        </IdFiscaleIVA>',
  ...(taxCode ? [`        <CodiceFiscale>${taxCode}</CodiceFiscale>`] : []), '        <Anagrafica>', '          <Denominazione>Rappresentante Sandbox</Denominazione>', '        </Anagrafica>', '      </DatiAnagrafici>', '    </RappresentanteFiscale>',
].join('\n');

interface L1Case {
  readonly code: string;
  readonly base: string;
  readonly description: string;
  readonly mutate?: (xml: string) => string;
  readonly codes?: readonly string[];
  readonly schemas?: FixtureExpectation['schemas'];
  readonly context?: FixtureExpectation['context'];
}

/** One bad file per SdI code the validator covers (≈ 45; plan §8.2 PR-13 "per-code fixture matrix"). */
const L1_CASES: readonly L1Case[] = [
  { code: '00001', base: 'srl-22', description: 'A file name with a 6-character progressive', context: { file_name: 'IT20150261996_ABCDEF.xml' } },
  { code: '00002', base: 'srl-22', description: 'A file name already used (own registry)', context: { file_name: 'IT20150261996_A0001.xml', file_name_used: true } },
  { code: '00003', base: 'srl-22', description: 'A file over 5 MB', context: { file_size: 5 * 1024 * 1024 + 1 } },
  { code: '00200', base: 'srl-22', description: 'Divisa removed', mutate: xml => replace(xml, '        <Divisa>EUR</Divisa>\n', ''), schemas: NEITHER },
  { code: '00201', base: 'srl-22', description: 'Sixty lines with an invalid rate: more than 50 format errors', schemas: NEITHER, codes: ['00200', '00201'], mutate: xml => {
    const line = /      <DettaglioLinee>[\s\S]*?<\/DettaglioLinee>\n/.exec(xml)![0].replace('<AliquotaIVA>22.00</AliquotaIVA>', '<AliquotaIVA>X</AliquotaIVA>');
    return replace(xml, '      <DatiRiepilogo>', `${line.repeat(60)}      <DatiRiepilogo>`);
  } },
  { code: '00300', base: 'srl-22', description: 'Transmitter IdCodice with a wrong check digit', mutate: xml => replace(xml, /(<IdTrasmittente>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>)(\d{11})/, (_m, head, vat) => head + badVat(vat)) },
  { code: '00301', base: 'srl-22', description: 'Supplier VAT number with a wrong check digit', mutate: xml => replaceAfter(xml, '<CedentePrestatore>', `<IdCodice>${text(xml, 'IdCodice', '<CedentePrestatore>')}</IdCodice>`, `<IdCodice>${badVat(text(xml, 'IdCodice', '<CedentePrestatore>'))}</IdCodice>`) },
  { code: '00302', base: 'forfettario-1500', description: 'Supplier codice fiscale with a wrong check character', mutate: xml => {
    const code = text(xml, 'CodiceFiscale', '<CedentePrestatore>');
    return replaceAfter(xml, '<CedentePrestatore>', `<CodiceFiscale>${code}</CodiceFiscale>`, `<CodiceFiscale>${badTaxCode(code)}</CodiceFiscale>`);
  } },
  { code: '00303', base: 'srl-22', description: 'A fiscal representative with a wrong VAT check digit', mutate: xml => replace(xml, '    </CedentePrestatore>\n', `    </CedentePrestatore>\n${representative(badVat(REPRESENTATIVE_VAT))}\n`) },
  { code: '00304', base: 'srl-22', description: 'A fiscal representative with a wrong codice fiscale', mutate: xml => replace(xml, '    </CedentePrestatore>\n', `    </CedentePrestatore>\n${representative(REPRESENTATIVE_VAT, badVat(REPRESENTATIVE_VAT))}\n`) },
  { code: '00305', base: 'srl-22', description: 'Customer VAT number with a wrong check digit', mutate: xml => replaceAfter(xml, '<CessionarioCommittente>', `<IdCodice>${text(xml, 'IdCodice', '<CessionarioCommittente>')}</IdCodice>`, `<IdCodice>${badVat(text(xml, 'IdCodice', '<CessionarioCommittente>'))}</IdCodice>`) },
  { code: '00306', base: 'forfettario-private', description: 'A private customer\'s codice fiscale with a wrong check character', mutate: xml => replaceAfter(xml, '<CessionarioCommittente>', `<CodiceFiscale>${text(xml, 'CodiceFiscale', '<CessionarioCommittente>')}`, `<CodiceFiscale>${badTaxCode(text(xml, 'CodiceFiscale', '<CessionarioCommittente>'))}`) },
  { code: '00313', base: 'srl-22', description: 'XXXXXXX for an Italian customer', mutate: xml => replace(xml, '<CodiceDestinatario>SBX0000</CodiceDestinatario>', '<CodiceDestinatario>XXXXXXX</CodiceDestinatario>') },
  { code: '00330', base: 'forfettario-pec', description: 'The recipient PEC is an SdI mailbox', mutate: xml => replace(xml, /<PECDestinatario>[^<]*<\/PECDestinatario>/, '<PECDestinatario>sdi01@pec.fatturapa.it</PECDestinatario>') },
  { code: '00400', base: 'forfettario-1500', description: 'A 0% line without Natura', mutate: xml => replaceAfter(xml, '<DettaglioLinee>', '\n        <Natura>N2.2</Natura>', '') },
  { code: '00401', base: 'srl-22', description: 'A 22% line with Natura N2.2', codes: ['00401', '00444'], mutate: xml => replace(xml, '<AliquotaIVA>22.00</AliquotaIVA>\n      </DettaglioLinee>', '<AliquotaIVA>22.00</AliquotaIVA>\n        <Natura>N2.2</Natura>\n      </DettaglioLinee>') },
  { code: '00403', base: 'srl-22', description: 'Dated the day after reception', mutate: xml => replace(xml, `<Data>${TODAY}</Data>`, '<Data>2026-12-02</Data>') },
  { code: '00404', base: 'srl-22', description: 'Number and year already sent (own registry)', context: { invoice_registered: true } },
  { code: '00409', base: 'srl-22', description: 'A batch with the same number twice', mutate: xml => replace(xml, '  </FatturaElettronicaBody>\n', `  </FatturaElettronicaBody>\n${/  <FatturaElettronicaBody>[\s\S]*<\/FatturaElettronicaBody>\n/.exec(xml)![0]}`) },
  { code: '00411', base: 'srl-22', description: 'A line with Ritenuta SI and no DatiRitenuta', mutate: xml => replace(xml, '<AliquotaIVA>22.00</AliquotaIVA>\n      </DettaglioLinee>', '<AliquotaIVA>22.00</AliquotaIVA>\n        <Ritenuta>SI</Ritenuta>\n      </DettaglioLinee>') },
  { code: '00413', base: 'forfettario-1500', description: 'A 0% cassa without Natura', mutate: xml => replaceAfter(xml, '<DatiCassaPrevidenziale>', '\n          <Natura>N2.2</Natura>', '') },
  { code: '00414', base: 'forfettario-1500', description: 'A 22% cassa with Natura', codes: ['00414', '00419', '00422', '00443'], mutate: xml => replaceAfter(xml, '<DatiCassaPrevidenziale>', '<AliquotaIVA>0.00</AliquotaIVA>', '<AliquotaIVA>22.00</AliquotaIVA>') },
  { code: '00415', base: 'forfettario-1500', description: 'A cassa with Ritenuta SI and no DatiRitenuta', mutate: xml => replaceAfter(xml, '<DatiCassaPrevidenziale>', '<AliquotaIVA>0.00</AliquotaIVA>', '<AliquotaIVA>0.00</AliquotaIVA>\n          <Ritenuta>SI</Ritenuta>') },
  { code: '00417', base: 'forfettario-private', description: 'A customer with neither VAT number nor codice fiscale', mutate: xml => replace(xml, /\n {8}<CodiceFiscale>[A-Z0-9]{16}<\/CodiceFiscale>(?=\n {8}<Anagrafica>\n {10}<Nome>Mario)/, '') },
  { code: '00418', base: 'credit-note', description: 'A credit note dated before its invoice', mutate: xml => replace(xml, /(<DatiFattureCollegate>\s*<IdDocumento>12<\/IdDocumento>\s*<Data>)2026-11-02/, (_m, head) => `${head}2026-12-15`) },
  { code: '00419', base: 'srl-22', description: 'Two rates and one summary', codes: ['00419', '00422', '00443'], mutate: xml => replaceAfter(xml, '<NumeroLinea>2</NumeroLinea>', '<AliquotaIVA>22.00</AliquotaIVA>', '<AliquotaIVA>10.00</AliquotaIVA>') },
  { code: '00420', base: 'srl-mixed-rates', description: 'N6.3 with split payment (S)', mutate: xml => replace(replaceEvery(xml, '<Natura>N4</Natura>', '<Natura>N6.3</Natura>'), '<Imposta>0.00</Imposta>\n        <RiferimentoNormativo>', '<Imposta>0.00</Imposta>\n        <EsigibilitaIVA>S</EsigibilitaIVA>\n        <RiferimentoNormativo>') },
  { code: '00421', base: 'srl-22', description: 'Imposta off by 2 cents', mutate: xml => replace(xml, '<Imposta>338.80</Imposta>', '<Imposta>338.82</Imposta>') },
  { code: '00422', base: 'srl-22', description: 'ImponibileImporto off by 2 euro (Imposta consistent with it)', mutate: xml => replace(replace(xml, '<ImponibileImporto>1540.00</ImponibileImporto>', '<ImponibileImporto>1542.00</ImponibileImporto>'), '<Imposta>338.80</Imposta>', '<Imposta>339.24</Imposta>') },
  { code: '00423', base: 'srl-22', description: 'PrezzoTotale off by 2 cents', mutate: xml => replace(xml, '<PrezzoTotale>1200.00</PrezzoTotale>', '<PrezzoTotale>1200.02</PrezzoTotale>') },
  { code: '00424', base: 'srl-22', description: 'Rates written as 0.22', mutate: xml => replace(replaceEvery(xml, '<AliquotaIVA>22.00</AliquotaIVA>', '<AliquotaIVA>0.22</AliquotaIVA>'), '<Imposta>338.80</Imposta>', '<Imposta>3.39</Imposta>') },
  { code: '00425', base: 'srl-22', description: 'A number without digits', mutate: xml => replace(xml, '<Numero>FV-12/2026</Numero>', '<Numero>FV-XII</Numero>') },
  { code: '00427', base: 'srl-22', description: 'A 6-character recipient code with FPR12', mutate: xml => replace(xml, '<CodiceDestinatario>SBX0000</CodiceDestinatario>', '<CodiceDestinatario>SBX000</CodiceDestinatario>') },
  { code: '00428', base: 'srl-22', description: 'versione FPA12 with FormatoTrasmissione FPR12', mutate: xml => replace(xml, 'versione="FPR12"', 'versione="FPA12"') },
  { code: '00429', base: 'forfettario-1500', description: 'A 0% summary without Natura', codes: ['00429', '00444'], mutate: xml => replaceAfter(xml, '<DatiRiepilogo>', '\n        <Natura>N2.2</Natura>', '') },
  { code: '00430', base: 'srl-22', description: 'A 22% summary with Natura', mutate: xml => replaceAfter(xml, '<DatiRiepilogo>', '<AliquotaIVA>22.00</AliquotaIVA>', '<AliquotaIVA>22.00</AliquotaIVA>\n        <Natura>N2.2</Natura>') },
  { code: '00437', base: 'srl-22', description: 'A document discount with neither percentage nor amount', mutate: xml => replace(xml, '        <ImportoTotaleDocumento>', '        <ScontoMaggiorazione>\n          <Tipo>SC</Tipo>\n        </ScontoMaggiorazione>\n        <ImportoTotaleDocumento>') },
  { code: '00438', base: 'srl-22', description: 'A line discount with neither percentage nor amount', mutate: xml => replace(xml, '        <PrezzoTotale>1200.00</PrezzoTotale>', '        <ScontoMaggiorazione>\n          <Tipo>SC</Tipo>\n        </ScontoMaggiorazione>\n        <PrezzoTotale>1200.00</PrezzoTotale>') },
  { code: '00443', base: 'srl-22', description: 'A 10% line of 0.50 with no 10% summary (a spare 4% summary keeps the count)', mutate: xml => replace(xml, '      <DatiRiepilogo>', [
    '      <DettaglioLinee>', '        <NumeroLinea>3</NumeroLinea>', '        <Descrizione>Arrotondamento sandbox</Descrizione>', '        <PrezzoUnitario>0.50</PrezzoUnitario>', '        <PrezzoTotale>0.50</PrezzoTotale>', '        <AliquotaIVA>10.00</AliquotaIVA>', '      </DettaglioLinee>',
    '      <DatiRiepilogo>', '        <AliquotaIVA>4.00</AliquotaIVA>', '        <ImponibileImporto>0.00</ImponibileImporto>', '        <Imposta>0.00</Imposta>', '      </DatiRiepilogo>', '      <DatiRiepilogo>',
  ].join('\n')) },
  { code: '00444', base: 'forfettario-1500', description: 'A line with N2.1 and no N2.1 summary', mutate: xml => replaceAfter(xml, '<DettaglioLinee>', '<Natura>N2.2</Natura>', '<Natura>N2.1</Natura>') },
  { code: '00445', base: 'forfettario-1500', description: 'The generic Natura N2', mutate: xml => replaceEvery(xml, '<Natura>N2.2</Natura>', '<Natura>N2</Natura>') },
  { code: '00471', base: 'srl-22', description: 'TD01 with the supplier as customer', mutate: xml => replaceAfter(xml, '<CessionarioCommittente>', `<IdCodice>${text(xml, 'IdCodice', '<CessionarioCommittente>')}</IdCodice>`, `<IdCodice>${text(xml, 'IdCodice', '<CedentePrestatore>')}</IdCodice>`) },
  { code: '00472', base: 'srl-22', description: 'TD21 with a customer other than the supplier', mutate: xml => replace(xml, '<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD21</TipoDocumento>') },
  { code: '00473', base: 'srl-22', description: 'TD17 from an Italian supplier', mutate: xml => replace(xml, '<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD17</TipoDocumento>') },
  { code: '00474', base: 'srl-mixed-rates', description: 'TD21 (supplier as customer) with a 0% line', mutate: xml => replace(replaceAfter(xml, '<CessionarioCommittente>', `<IdCodice>${text(xml, 'IdCodice', '<CessionarioCommittente>')}</IdCodice>`, `<IdCodice>${text(xml, 'IdCodice', '<CedentePrestatore>')}</IdCodice>`), '<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD21</TipoDocumento>') },
  { code: '00475', base: 'forfettario-private', description: 'TD16 with a customer without VAT number', mutate: xml => replace(xml, '<TipoDocumento>TD01</TipoDocumento>', '<TipoDocumento>TD16</TipoDocumento>') },
  { code: '00476', base: 'srl-foreign-business', description: 'A foreign supplier and a foreign customer', mutate: xml => replaceAfter(xml, '<CedentePrestatore>', '<IdPaese>IT</IdPaese>', '<IdPaese>DE</IdPaese>') },
];

/** Files where the two invoice schemas disagree, or where the raw probe text of the repo map breaks the XSD (the renderer sanitises it). */
const SCHEMA_CASES: readonly (Omit<L1Case, 'code'> & { readonly name: string })[] = [
  { name: 'rf21', base: 'forfettario-1500', description: 'RF21 exists only from XSD 1.2.4', schemas: { 'fatturapa-1.2.3': false, 'fatturapa-1.2.4': true }, codes: ['00200'], mutate: xml => replace(xml, '<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF21</RegimeFiscale>') },
  { name: 'raw-apostrophe', base: 'srl-full', description: 'The raw typographic apostrophe of L’Officina', schemas: NEITHER, codes: ['00200'], mutate: xml => replace(xml, "L'Officina", 'L’Officina') },
  { name: 'raw-euro', base: 'srl-full', description: 'A raw euro sign and en dash in Descrizione', schemas: NEITHER, codes: ['00200'], mutate: xml => replace(xml, 'Canone mensile 100 EUR incluso - novembre', 'Canone mensile 100 € incluso – novembre') },
  { name: 'raw-street-64', base: 'srl-full', description: 'A 64-character street', schemas: NEITHER, codes: ['00200'], mutate: xml => replace(xml, '<Indirizzo>Via di Prova</Indirizzo>\n        <NumeroCivico>7', `<Indirizzo>${'Via della Prova Lunghissima '.repeat(3).slice(0, 64)}</Indirizzo>\n        <NumeroCivico>7`) },
  { name: 'raw-name-81', base: 'srl-full', description: 'An 81-character customer name', schemas: NEITHER, codes: ['00200'], mutate: xml => replace(xml, "<Denominazione>L'Officina S.r.l.</Denominazione>", `<Denominazione>${'X'.repeat(81)}</Denominazione>`) },
];

function simplified(regime: string, amount: string, supplierVat: string, customerVat: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronicaSemplificata xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.0" versione="FSM10">
  <FatturaElettronicaHeader>
    <DatiTrasmissione>
      <IdTrasmittente>
        <IdPaese>IT</IdPaese>
        <IdCodice>${supplierVat}</IdCodice>
      </IdTrasmittente>
      <ProgressivoInvio>S1</ProgressivoInvio>
      <FormatoTrasmissione>FSM10</FormatoTrasmissione>
      <CodiceDestinatario>SBX0000</CodiceDestinatario>
    </DatiTrasmissione>
    <CedentePrestatore>
      <IdFiscaleIVA>
        <IdPaese>IT</IdPaese>
        <IdCodice>${supplierVat}</IdCodice>
      </IdFiscaleIVA>
      <Denominazione>Sandbox Esempio SRL</Denominazione>
      <Sede>
        <Indirizzo>Via di Prova</Indirizzo>
        <CAP>00100</CAP>
        <Comune>Roma</Comune>
        <Provincia>RM</Provincia>
        <Nazione>IT</Nazione>
      </Sede>
      <RegimeFiscale>${regime}</RegimeFiscale>
    </CedentePrestatore>
    <CessionarioCommittente>
      <IdentificativiFiscali>
        <IdFiscaleIVA>
          <IdPaese>IT</IdPaese>
          <IdCodice>${customerVat}</IdCodice>
        </IdFiscaleIVA>
      </IdentificativiFiscali>
    </CessionarioCommittente>
  </FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGenerali>
      <DatiGeneraliDocumento>
        <TipoDocumento>TD07</TipoDocumento>
        <Divisa>EUR</Divisa>
        <Data>${TODAY}</Data>
        <Numero>S-1</Numero>
      </DatiGeneraliDocumento>
    </DatiGenerali>
    <DatiBeniServizi>
      <Descrizione>Fornitura sandbox</Descrizione>
      <Importo>${amount}</Importo>
      <DatiIVA>
        <Aliquota>0.00</Aliquota>
      </DatiIVA>
      <Natura>N2.2</Natura>
    </DatiBeniServizi>
  </FatturaElettronicaBody>
</p:FatturaElettronicaSemplificata>
`;
}

/** Every fixture file (relative path → content), the manifest included. */
export function buildFixtures(): Map<string, string> {
  const files = new Map<string, string>();
  const expectations: FixtureExpectation[] = [];
  const golden = new Map<string, string>();
  for (const entry of GOLDEN_CASES) {
    const { invoice, context } = deriveCase(entry);
    const result = renderInvoice({ invoice, issuer: entry.profile, number: entry.number, mode: entry.mode ?? 'live', ...(entry.transmission ? { transmission: entry.transmission } : {}) });
    if (!result.ok) throw new Error(`${entry.name}: ${result.errors.map(error => `${error.code} ${error.pointer}`).join(', ')}`);
    golden.set(entry.name, result.xml);
    files.set(`golden/${entry.name}.xml`, result.xml);
    expectations.push({ file: `golden/${entry.name}.xml`, kind: 'golden', description: entry.description, schemas: BOTH, codes: [], context: { reception_date: context.today } });
  }
  const base = (name: string) => {
    const xml = golden.get(name);
    if (!xml) throw new Error(`Unknown golden base ${name}`);
    return xml;
  };
  for (const { type, title, buyer, purchase } of foreignExamples) {
    const file = `golden/self-${type.toLowerCase()}.xml`;
    files.set(file, renderSelfInvoiceExample({ buyer, purchase, as_of: TODAY }).xml);
    expectations.push({ file, kind: 'golden', description: title, schemas: BOTH, codes: [], context: { reception_date: TODAY } });
  }
  for (const entry of L1_CASES) {
    const file = `l1/${entry.code}.xml`;
    files.set(file, entry.mutate ? entry.mutate(base(entry.base)) : base(entry.base));
    expectations.push({ file, kind: 'l1', description: `${entry.description} (from golden/${entry.base}.xml)`, schemas: entry.schemas ?? BOTH, codes: entry.codes ?? [entry.code], context: { reception_date: TODAY, ...entry.context } });
  }
  for (const entry of SCHEMA_CASES) {
    const file = `schema/${entry.name}.xml`;
    files.set(file, entry.mutate!(base(entry.base)));
    expectations.push({ file, kind: 'schema', description: `${entry.description} (from golden/${entry.base}.xml)`, schemas: entry.schemas!, codes: entry.codes!, context: { reception_date: TODAY } });
  }
  const supplierVat = text(base('srl-22'), 'IdCodice', '<CedentePrestatore>');
  const customerVat = text(base('srl-22'), 'IdCodice', '<CessionarioCommittente>');
  files.set('fsm/00460.xml', simplified('RF01', '500.00', supplierVat, customerVat));
  expectations.push({ file: 'fsm/00460.xml', kind: 'l1', description: 'A simplified invoice of 500 euro under RF01', schemas: { 'fsm-1.0.2': true, 'fsm-1.0.3': true }, codes: ['00460'], context: { reception_date: TODAY } });
  files.set('fsm/rf19-over-400.xml', simplified('RF19', '500.00', supplierVat, customerVat));
  expectations.push({ file: 'fsm/rf19-over-400.xml', kind: 'golden', description: 'A forfettario simplified invoice of 500 euro: exempt from the 400 euro ceiling', schemas: { 'fsm-1.0.2': true, 'fsm-1.0.3': true }, codes: [], context: { reception_date: TODAY } });

  files.set('fsm/rf21.xml', simplified('RF21', '100.00', supplierVat, customerVat));
  expectations.push({ file: 'fsm/rf21.xml', kind: 'schema', description: 'The January RF21 addition for simplified invoices',
    schemas: { 'fsm-1.0.2': false, 'fsm-1.0.3': true }, codes: ['00200'], context: { reception_date: TODAY } });

  files.set('manifest.json', `${JSON.stringify({
    $comment: 'Generated by packages/fatturapa/scripts/gen-fixtures.ts. The declared verdicts that the WASM validator (vitest) and Python lxml (tests/integration/test_fatturapa_oracle.py) must both reproduce.',
    fixtures: expectations,
  }, null, 2)}\n`);
  return files;
}

/** Paths whose committed content differs from a fresh generation. */
export function staleFixtures(files = buildFixtures()): string[] {
  const stale: string[] = [];
  for (const [file, content] of files) {
    let committed: string | undefined;
    try { committed = readFileSync(path.join(FIXTURES_DIR, file), 'utf8'); } catch { committed = undefined; }
    if (committed !== content) stale.push(file);
  }
  return stale;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = buildFixtures();
  if (process.argv.includes('--check')) {
    const stale = staleFixtures(files);
    for (const file of stale) console.error(`stale fixture: ${file}`);
    if (stale.length > 0) { console.error('Run npm run fixtures:gen -w @openfatture/fatturapa'); process.exitCode = 1; }
    else console.log(`fixtures: ${files.size} files up to date`);
  } else {
    for (const [file, content] of files) {
      mkdirSync(path.dirname(path.join(FIXTURES_DIR, file)), { recursive: true });
      writeFileSync(path.join(FIXTURES_DIR, file), content);
    }
    console.log(`fixtures: wrote ${files.size} files`);
  }
}
