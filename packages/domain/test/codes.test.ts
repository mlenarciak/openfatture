import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LISTS, XSD_FILE, XSD_1_2_4 } from '../scripts/code-lists.source.js';
import { readXsdEnumerations, REPO_ROOT, staleCodeFiles } from '../scripts/gen-codes.js';
import {
  altriDatiGestionaliList, causalePagamentoCodes, causalePagamentoList, codeLists, findCode, isCodeIssuable, issuableCodes, issuableCodeSchema, naturaAllCodes,
  naturaCodes, naturaSchema, regimeFiscaleAllCodes, regimeFiscaleCodes, regimeFiscaleList, regimeFiscaleSchema, tipoDocumentoCodes, type CivilDate, type CodeList,
} from '../src/index.js';
import * as codes from '../src/codes/index.js';

const { enums } = readXsdEnumerations();
const lists = Object.values(codeLists) as CodeList[];

describe('code lists vs the pinned XSD', () => {
  it('the committed files are exactly what the generator produces (run `npm run codes:gen`)', () => {
    expect(staleCodeFiles()).toEqual([]);
  });

  it('contain 100% of each XSD enumeration, in order, with no extras beyond declared newer-XSD additions', () => {
    for (const source of LISTS.filter(list => list.xsdType)) {
      const list = codeLists[source.id as keyof typeof codeLists] as CodeList;
      const xsdValues = enums.get(source.xsdType!)!.map(entry => entry.value);
      const fromXsd = list.entries.filter(entry => !entry.xsd_version_added).map(entry => entry.code);
      expect(fromXsd, source.id).toEqual(xsdValues);
      for (const added of list.entries.filter(entry => entry.xsd_version_added)) expect(xsdValues, `${source.id} ${added.code}`).not.toContain(added.code);
    }
  });

  it('records all January descriptions in the new XSD and retains the prior text by code', () => {
    const next = readXsdEnumerations(REPO_ROOT, XSD_1_2_4.file);
    for (const source of LISTS.filter(list => list.xsdType)) {
      const list = codeLists[source.id as keyof typeof codeLists] as CodeList;
      const revised = next.enums.get(source.xsdType!)!;
      expect(list.entries.map(e => e.code).sort(), source.id).toEqual(revised.map(e => e.value).sort());
      for (const item of revised) {
        const original = enums.get(source.xsdType!)!.find(e => e.value === item.value);
        const entry = findCode(list, item.value)!;
        if (original) expect(entry.xsd_documentation, entry.code).toEqual(original.documentation);
        if (original && original.documentation !== item.documentation) {
          expect(entry.xsd_updates, entry.code).toEqual([{ version: '1.2.4', effective_from: '2027-01-11', documentation: item.documentation }]);
          expect(list.sources.some(s => s.sha256 === next.sha256 && s.source_url === XSD_1_2_4.url)).toBe(true);
        } else {
          expect(entry.xsd_updates).toBeUndefined();
          expect(entry.xsd_documentation, entry.code).toBe(item.documentation);
        }
      }
    }
  });

  it('covers the lists of plan §3.2', () => {
    expect(Object.keys(codeLists).sort()).toEqual(['altri_dati_gestionali', 'causale_pagamento', 'condizioni_pagamento', 'esigibilita_iva', 'modalita_pagamento', 'natura', 'regime_fiscale', 'socio_unico', 'stato_liquidazione', 'tipo_cassa', 'tipo_documento', 'tipo_ritenuta']);
  });

  it('has unique codes and non-empty bilingual labels everywhere', () => {
    for (const list of lists) {
      expect(new Set(list.entries.map(entry => entry.code)).size, list.id).toBe(list.entries.length);
      for (const entry of list.entries) {
        expect(entry.label.it.trim(), `${list.id} ${entry.code}`).not.toBe('');
        expect(entry.label.en.trim(), `${list.id} ${entry.code}`).not.toBe('');
      }
      expect(list.title.it && list.title.en).toBeTruthy();
      expect(list.sources.length).toBeGreaterThan(0);
      for (const source of list.sources) expect(source.source_url).toMatch(/^https:\/\//);
    }
  });

  it.each([XSD_FILE, XSD_1_2_4.file])('refuses a change to the pinned bytes of %s', file => {
    const root = mkdtempSync(path.join(tmpdir(), 'openfatture-codes-'));
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    copyFileSync(path.join(REPO_ROOT, path.dirname(file), 'sources.json'), path.join(root, path.dirname(file), 'sources.json'));
    writeFileSync(path.join(root, file), '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>');
    try { expect(() => readXsdEnumerations(root, file)).toThrow(/does not match sources.json/); } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('product rules on the code lists', () => {
  it('Natura: generic N2/N3/N6 are known (to read old files) but never issued (00445)', () => {
    for (const generic of ['N2', 'N3', 'N6'] as const) {
      expect(naturaAllCodes).toContain(generic);
      expect(naturaCodes).not.toContain(generic);
      expect(naturaSchema.safeParse(generic).success).toBe(false);
      expect(findCode(codeLists.natura, generic)).toMatchObject({ status: 'retired', retired: { sdi_error: '00445', since: '2021-01-01' } });
    }
    expect(naturaCodes).toEqual(['N1', 'N2.1', 'N2.2', 'N3.1', 'N3.2', 'N3.3', 'N3.4', 'N3.5', 'N3.6', 'N4', 'N5', 'N6.1', 'N6.2', 'N6.3', 'N6.4', 'N6.5', 'N6.6', 'N6.7', 'N6.8', 'N6.9', 'N7']);
  });

  it('RegimeFiscale: RF03 is absent; RF21 is gated to reception from 2027-01-11 and restricted to third-sector entities', () => {
    expect(regimeFiscaleSchema.safeParse('RF03').success).toBe(false);
    const rf21 = findCode(regimeFiscaleList, 'RF21')!;
    expect(rf21).toMatchObject({ available_from: '2027-01-11', restricted_to: 'third_sector_entity', xsd_version_added: '1.2.4' });
    const third = { third_sector_entity: true } as const;
    expect(isCodeIssuable(rf21, { reception_date: '2027-01-10', ...third })).toBe(false);
    expect(isCodeIssuable(rf21, { reception_date: '2027-01-11', ...third })).toBe(true);
    expect(isCodeIssuable(rf21, { reception_date: '2027-02-01' })).toBe(false); // not offered without the third-sector choice
    expect(isCodeIssuable(rf21, { reception_date: '2027-02-01', ...third, max_xsd_version: '1.2.3' })).toBe(false); // adapter still on 1.2.3
    expect(isCodeIssuable(rf21, { reception_date: '2027-02-01', ...third, max_xsd_version: '1.2.4' })).toBe(true);
    expect(issuableCodes(regimeFiscaleList, { reception_date: '2026-12-01', ...third })).not.toContain('RF21');
    expect(issuableCodes(regimeFiscaleList, { reception_date: '2027-02-01' })).not.toContain('RF21');
    expect(issuableCodes(regimeFiscaleList, { reception_date: '2027-02-01' })).toContain('RF19');
    expect(findCode(regimeFiscaleList, 'RF19')!.restricted_to).toBeUndefined();
  });

  it('RegimeFiscale: the default codes, type and schema never contain RF21; only an unlocking context does', () => {
    expect(regimeFiscaleAllCodes).toContain('RF21');
    expect(regimeFiscaleCodes).not.toContain('RF21');
    const result = regimeFiscaleSchema.safeParse('RF21');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('code_not_issuable');
    expect(regimeFiscaleSchema.parse('RF19')).toBe('RF19');
    const schemaFor = (reception_date: CivilDate) => issuableCodeSchema(regimeFiscaleList, { reception_date, third_sector_entity: true });
    expect(schemaFor('2027-01-10').safeParse('RF21').success).toBe(false);
    expect(schemaFor('2027-01-11').safeParse('RF21').success).toBe(true);
    expect(issuableCodeSchema(regimeFiscaleList, { reception_date: '2027-01-11' }).safeParse('RF21').success).toBe(false);
  });

  it('rejects a malformed reception date or XSD version instead of comparing strings', () => {
    const rf21 = findCode(regimeFiscaleList, 'RF21')!;
    for (const reception_date of ['2027-1-11', '2027-1-05', '2027-02-30', '', '20270111']) {
      expect(() => isCodeIssuable(rf21, { reception_date: reception_date as CivilDate, third_sector_entity: true }), reception_date).toThrow(RangeError);
      expect(() => issuableCodes(regimeFiscaleList, { reception_date: reception_date as CivilDate }), reception_date).toThrow(RangeError);
    }
    expect(() => isCodeIssuable(rf21, { reception_date: '2027-02-01', max_xsd_version: 'v1.2' })).toThrow(RangeError);
  });

  it('every default xxxCodes / xxxSchema leaves out retired, date-gated and restricted codes', () => {
    const exports = codes as unknown as Record<string, unknown>;
    for (const source of LISTS) {
      const list = codeLists[source.id as keyof typeof codeLists] as CodeList;
      const defaults = exports[`${source.name}Codes`] as readonly string[];
      const expected = list.entries.filter(entry => entry.status === 'active' && !entry.available_from && !entry.restricted_to && !entry.xsd_version_added).map(entry => entry.code);
      expect(defaults, source.id).toEqual(expected);
      const schema = exports[`${source.name}Schema`] as { safeParse(value: unknown): { success: boolean } } | undefined;
      expect(schema !== undefined, source.id).toBe(Boolean(source.xsdType));
      if (schema) for (const entry of list.entries) expect(schema.safeParse(entry.code).success, `${source.id} ${entry.code}`).toBe(defaults.includes(entry.code));
    }
  });

  it('schema issues carry stable messages for the problem+json mapper', () => {
    expect(naturaSchema.safeParse('N2').error?.issues[0]?.message).toBe('code_retired');
    expect(findCode(codeLists.natura, 'N2')?.retired?.sdi_error).toBe('00445');
    expect(naturaSchema.safeParse('N9').error?.issues[0]?.message).toBe('invalid_code');
    expect(naturaSchema.safeParse(2).error?.issues[0]?.message).toBe('invalid_code');
  });

  it('TipoDocumento: the FPR12 values only (no TD07–TD12)', () => {
    for (const code of ['TD07', 'TD08', 'TD09', 'TD10', 'TD11', 'TD12']) expect(tipoDocumentoCodes).not.toContain(code);
    expect(tipoDocumentoCodes).toContain('TD24');
    expect(tipoDocumentoCodes).toContain('TD29');
  });

  it('CausalePagamento: Z is retired for invoices from 2021 and the descriptions are flagged uncertain', () => {
    expect(causalePagamentoCodes).not.toContain('Z');
    expect(causalePagamentoCodes).toContain('ZO');
    expect(causalePagamentoList.label_confidence).toBe('U');
    expect(causalePagamentoList.label_note?.it).toMatch(/verificare/);
  });

  it('AltriDatiGestionali: every TipoDato fits String10Type, with ENASARCO under CASSA-PREV', () => {
    for (const entry of altriDatiGestionaliList.entries) expect(entry.code).toMatch(/^[\x20-\x7e]{1,10}$/);
    expect(findCode(altriDatiGestionaliList, 'CASSA-PREV')).toBeDefined();
    expect(findCode(codeLists.tipo_cassa, 'TC07')!.note?.en).toMatch(/CASSA-PREV/);
    expect(altriDatiGestionaliList.sources.every(source => source.kind === 'specification')).toBe(true);
  });
});
