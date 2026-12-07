import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOGUE_FILE, renderCatalogue } from '../scripts/gen-catalogue.js';
import { isSdiErrorCode, RENDER_ISSUES, RULE_SOURCES, SDI_ERROR_CODES, SDI_RULES, sdiErrorCode, sdiRule } from '../src/index.js';

describe('the SdI rule catalogue (docs: one page per rejection code, PR-12 and PR-60)', () => {
  it('is committed up to date (npm run catalogue:gen -w @openfatture/fatturapa)', () => {
    expect(readFileSync(CATALOGUE_FILE, 'utf8')).toBe(renderCatalogue());
  });

  it('has one rule per SdI code, in order, each with IT and EN text, a fix and a primary source', () => {
    const codes = SDI_RULES.map(rule => rule.code);
    expect(codes).toEqual([...new Set(codes)].sort());
    for (const rule of SDI_RULES) {
      expect(rule.code).toMatch(/^\d{5}$/);
      for (const text of [rule.description, rule.fix]) {
        expect(text.it.length, rule.code).toBeGreaterThan(10);
        expect(text.en.length, rule.code).toBeGreaterThan(10);
        expect(text.it, rule.code).not.toBe(text.en);
      }
      expect(rule.source_url).toMatch(/^https:\/\/www\.(fatturapa\.gov\.it|agenziaentrate\.gov\.it)\//);
      expect(rule.formats.length).toBeGreaterThan(0);
    }
    // The plan's L1 list (§3.5), plus the checksum-only identity codes and the file and schema codes.
    for (const code of ['00001', '00002', '00003', '00200', '00201', '00305', '00306', '00313', '00330', '00400', '00401', '00403', '00404', '00409', '00411', '00413', '00414', '00415', '00417', '00418', '00419', '00420', '00421', '00422', '00423', '00424', '00425', '00427', '00428', '00429', '00430', '00437', '00438', '00443', '00444', '00445', '00460', '00471', '00472', '00473', '00474', '00475', '00476']) expect(sdiRule(code).code).toBe(code);
    expect(() => sdiRule('00477')).toThrow(RangeError);
  });

  it('gives every renderer issue (and each of its reasons) an IT and an EN message', () => {
    for (const [code, definition] of Object.entries(RENDER_ISSUES)) {
      for (const text of [definition.message, ...Object.values(definition.reasons ?? {}).map(reason => reason.message)]) {
        expect(text.it.length, code).toBeGreaterThan(10);
        expect(text.en.length, code).toBeGreaterThan(10);
      }
    }
  });

  it('states every tolerance in IT and EN', () => {
    const tolerances = SDI_RULES.filter(rule => rule.tolerance);
    expect(tolerances.map(rule => rule.code)).toEqual(['00421', '00422', '00423']);
    for (const rule of tolerances) expect(rule.tolerance!.it, rule.code).not.toBe(rule.tolerance!.en);
  });

  it('lists every SdI error code with SdI\'s own description, the checked ones included', () => {
    const codes = SDI_ERROR_CODES.map(entry => entry.code);
    expect(codes).toEqual([...codes].sort());
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of SDI_RULES) expect(isSdiErrorCode(rule.code), rule.code).toBe(true);
    for (const entry of SDI_ERROR_CODES) expect(entry.description.length, entry.code).toBeGreaterThan(10);
    expect(sdiErrorCode('00423').description).toBe('2.2.1.11 <PrezzoTotale> non calcolato secondo le regole definite nelle specifiche tecniche');
    expect(sdiErrorCode('00311').source_url).toBe(RULE_SOURCES.elenco_controlli);
    // Allegato A 1.10 only: the VAT-group codes (00327 since 15 May 2026), 00313, 00330, 00460.
    expect(sdiErrorCode('00327')).toMatchObject({ description: '1.4.1.2 <CodiceFiscale> di gruppo IVA non riferito ad un partecipante, in assenza di <IdFiscaleIVA> di gruppo IVA', source_url: RULE_SOURCES.allegato_a, checked_locally: false });
    expect(sdiErrorCode('00330').description).toBe('1.1.6 <PECDestinatario> contenente un valore non ammesso');
    expect(['00325', '00326', '00313', '00460'].every(isSdiErrorCode)).toBe(true);
    for (const entry of SDI_ERROR_CODES) {
      expect(entry.description.length, entry.code).toBeLessThanOrEqual(1000);
      expect(entry.summary.it && entry.summary.en && entry.hint.it && entry.hint.en, entry.code).toBeTruthy();
      expect(entry.checked_locally, entry.code).toBe(SDI_RULES.some(rule => rule.code === entry.code));
    }
    expect(isSdiErrorCode('99999')).toBe(false);
    expect(() => sdiErrorCode('99999')).toThrow(RangeError);
  });
});
