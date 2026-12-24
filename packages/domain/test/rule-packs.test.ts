import { describe, expect, it } from 'vitest';
import {
  addDays, coefficientGroupFor, findRulePack, isEffective, isSanitized, IT_2026, IT_2027, IT_RULE_PACKS, rulePackFor, sdiRuleSetFor, uncertaintyIds, WORDING_2026, WORDING_2027_DUAL_CITATION,
  type RuleParameter, type RulePack,
} from '../src/index.js';

/** Every `RuleParameter` in a pack, with its path. */
function parameters(value: unknown, path = ''): Array<[string, RuleParameter<unknown>]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  if ('value' in value && 'source_url' in value && 'confidence' in value) return [[path, value as RuleParameter<unknown>]];
  return Object.entries(value).flatMap(([key, entry]) => parameters(entry, `${path}/${key}`));
}

describe('rule packs (plan §3.10, ADR-0014)', () => {
  it.each(IT_RULE_PACKS.map(pack => [pack.version, pack] as const))('%s: every parameter has a source, a confidence and a review date, and is in force for the whole pack', (_version, pack: RulePack) => {
    const all = parameters(pack);
    expect(all.length).toBeGreaterThan(30);
    for (const [path, parameter] of all) {
      expect(parameter.source_url, path).toMatch(/^https:\/\/[a-z0-9.-]+\//);
      expect(['V', 'S', 'U', 'P'], path).toContain(parameter.confidence);
      expect(parameter.last_reviewed, path).toBe(path === '/vat/foreign_outside_limit' ? '2026-12-24'
        : path === '/vat/operation_annotations' ? '2026-12-20' : '2026-11-30');
      expect(isEffective(parameter, pack.covers.from) && isEffective(parameter, pack.covers.to), path).toBe(true);
      if (parameter.uncertainty) expect(uncertaintyIds, path).toContain(parameter.uncertainty);
      if (parameter.confidence === 'U') expect(parameter.uncertainty, path).toBeDefined();
    }
    for (const pending of pack.pending) expect(pending.confidence).toBe('P');
  });

  it('selects the pack by invoice date, and only 2026 and 2027 exist', () => {
    expect(rulePackFor('2026-01-01')).toBe(IT_2026);
    expect(rulePackFor('2026-12-31')).toBe(IT_2026);
    expect(rulePackFor('2027-01-01')).toBe(IT_2027);
    expect(findRulePack('2025-12-31')).toBeUndefined();
    expect(() => rulePackFor('2028-01-01')).toThrow(RangeError);
  });

  it('ships the 2026 values in force and leaves the DDL Bilancio 2027 values out (U-16)', () => {
    expect(IT_2026.forfettario).toMatchObject({ revenue_cap: { value: '85000.00', confidence: 'V' }, immediate_exit: { value: '100000.00' }, employment_income_cap: { value: '35000.00', effective_to: '2026-12-31' } });
    expect(IT_2027.forfettario).toMatchObject({ revenue_cap: { value: '85000.00', confidence: 'V' }, immediate_exit: { value: '100000.00' }, employment_income_cap: { value: '30000.00', confidence: 'V' } });
    // No parameter of the 2027 pack carries a value the DDL would introduce, and none is pending.
    const values = parameters(IT_2027).map(([, parameter]) => JSON.stringify(parameter.value));
    for (const ddl of ['"115000.00"', '"35000.00"']) expect(values).not.toContain(ddl);
    expect(parameters(IT_2027).filter(([, parameter]) => parameter.confidence === 'P')).toEqual([]);
    expect(IT_2027.pending).toEqual([expect.objectContaining({ uncertainty: 'U-16', confidence: 'P' })]);
    expect(IT_2027.social_security.inps).toBeUndefined();
    expect(IT_2026.social_security.inps).toMatchObject({ gestione_separata_rate: { value: '26.07', confidence: 'V' }, gestione_separata_reduced_rate: { value: '24.00' } });
  });

  it('has the stamp-duty rules: 2 euro above 77.47, the trigger natures, the exclusions, the F24 codes', () => {
    for (const pack of IT_RULE_PACKS) {
      expect(pack.stamp_duty.amount.value).toBe('2.00');
      expect(pack.stamp_duty.threshold.value).toBe('77.47');
      expect(pack.stamp_duty.natures.value).toEqual(['N2.1', 'N2.2', 'N3.5', 'N3.6', 'N4']);
      expect(pack.stamp_duty.excluded_document_types.value).toEqual(['TD16', 'TD17', 'TD18', 'TD19', 'TD28']);
      expect(pack.stamp_duty.f24_codes.value).toEqual({ q1: '2521', q2: '2522', q3: '2523', q4: '2524', penalties: '2525', interest: '2526' });
      expect(pack.stamp_duty.payment_deadlines.value.map(deadline => deadline.id)).toEqual(['stamp_duty_q1', 'stamp_duty_q2', 'stamp_duty_q3', 'stamp_duty_q4']);
    }
    expect(IT_2027.stamp_duty.payment_deadlines.value.at(-1)!.date).toBe('2028-02-29');
  });

  it('switches the SdI rule set and XSD on the expected reception date 2027-01-11 (ARCH-10)', () => {
    expect(sdiRuleSetFor(IT_2026, '2027-01-10')).toMatchObject({ id: 'sdi-1.8.4', xsd_version: '1.2.3' });
    expect(sdiRuleSetFor(IT_2026, '2027-01-11')).toMatchObject({ id: 'sdi-1.8.5', xsd_version: '1.2.4' });
    // A document finalized on 2027-01-09 and sent through Aruba (2 days) is received under 1.2.4.
    expect(sdiRuleSetFor(IT_2027, addDays('2027-01-09', IT_2027.adapter_allowance_days.value.aruba)).xsd_version).toBe('1.2.4');
    expect(IT_2026.adapter_allowance_days.value).toEqual({ sandbox: 0, manual: 0, 'sdi-direct': 0, aruba: 2, pec: 1 });
  });

  it('keeps every wording within its FatturaPA element (Causale 200, RiferimentoNormativo 100, Latin-1)', () => {
    expect(WORDING_2026.regime).toHaveLength(138);
    expect(WORDING_2026.no_withholding_c67).toHaveLength(150);
    for (const wording of [WORDING_2026, WORDING_2027_DUAL_CITATION]) {
      expect(wording.regime.length).toBeLessThanOrEqual(200);
      expect(wording.no_withholding_c67.length).toBeLessThanOrEqual(200);
      expect(wording.riferimento_normativo.length).toBeLessThanOrEqual(100);
      for (const text of Object.values(wording)) {
        expect(isSanitized(text, 'latin1'), text).toBe(true);
        expect(text).toContain(text === wording.riferimento_normativo ? 'L.190/2014' : 'Legge n. 190');
        expect(text.toLowerCase()).not.toContain('forfetario');
      }
    }
    expect(IT_2026.forfettario.wording.regime.value.dual_citation).toBeUndefined();
    expect(IT_2027.forfettario.wording.regime).toMatchObject({ uncertainty: 'U-01', confidence: 'U', value: { keep_2026_wording: WORDING_2026.regime, dual_citation: WORDING_2027_DUAL_CITATION.regime } });
  });

  it('maps ATECO 2007 codes to one coefficient group each', () => {
    const groups = IT_2026.forfettario.coefficient_groups.value;
    expect(groups.map(group => group.coefficient).sort()).toEqual(['40.00', '40.00', '40.00', '40.00', '54.00', '62.00', '67.00', '78.00', '86.00']);
    const prefixes = groups.flatMap(group => group.ateco_2007_prefixes);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(coefficientGroupFor(IT_2026, '62.01.00')).toMatchObject({ id: 'other', coefficient: '67.00' });
    expect(coefficientGroupFor(IT_2026, '70.22.09')).toMatchObject({ coefficient: '78.00' });
    expect(coefficientGroupFor(IT_2026, '46.19.01')).toMatchObject({ id: 'trade_intermediaries', coefficient: '62.00' });
    expect(coefficientGroupFor(IT_2026, '46.90.00')).toMatchObject({ id: 'trade', coefficient: '40.00' });
    expect(coefficientGroupFor(IT_2026, '47.81.01')).toMatchObject({ coefficient: '40.00' });
    expect(coefficientGroupFor(IT_2026, '47.89.09')).toMatchObject({ coefficient: '54.00' });
    expect(coefficientGroupFor(IT_2026, '43.21.01')).toMatchObject({ coefficient: '86.00' });
    expect(coefficientGroupFor(IT_2026, '04.00.00')).toBeUndefined();
  });
});
