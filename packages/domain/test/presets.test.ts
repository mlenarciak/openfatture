import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  companyFiscalProfileSchema, createPresetProfile, developerPresetIds, developerPresets, isSyntheticProfile, pendingCockpitCards, profileIssues,
  SYNTHETIC_CF_SURNAME, validateCodiceFiscale,
} from '../src/index.js';

describe('developer-sandbox presets (UX-02)', () => {
  it('offers the four presets of Path D, with IT and EN copy', () => {
    expect(developerPresets.map(preset => preset.id)).toEqual(['forfettario_professional', 'forfettario_trader', 'srl', 'rf01_professional']);
    for (const preset of developerPresets) {
      expect(preset.label.it && preset.label.en && preset.description.it && preset.description.en).toBeTruthy();
      expect(preset.description.it).not.toBe(preset.description.en);
    }
  });

  it.each(developerPresetIds)('%s validates, with no rule issues', id => {
    const profile = createPresetProfile(id);
    expect(companyFiscalProfileSchema.safeParse(profile).success).toBe(true);
    expect(profileIssues(profile)).toEqual([]);
  });

  it('has the regime of its name', () => {
    expect(createPresetProfile('forfettario_professional')).toMatchObject({ segment: 'forfettario', tax_regime: 'RF19', activity_kind: 'professional', social_security: { scheme: 'gestione_separata' }, forfettario: { inps_recharge: { enabled: true, rate: '4.00' }, stamp_duty_policy: 'charge_customer' } });
    expect(createPresetProfile('forfettario_trader')).toMatchObject({ segment: 'forfettario', tax_regime: 'RF19', activity_kind: 'business', social_security: { scheme: 'artigiani_commercianti' }, forfettario: { inps_recharge: { enabled: false } } });
    expect(createPresetProfile('srl')).toMatchObject({ segment: 'societa', legal_form: 'srl', tax_regime: 'RF01', rea: { office: 'RM', liquidation_status: 'LN' }, ordinario: { vat_default_rate: '22.00' } });
    expect(createPresetProfile('rf01_professional')).toMatchObject({ segment: 'ordinario', tax_regime: 'RF01', activity_kind: 'professional', ordinario: { withholding: { type: 'RT01', rate: '20.00', causale: 'A' }, cassa: { type: 'TC04', rate: '4.00' } } });
  });

  it('uses only synthetic identities and reserved addresses, for any seed', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 1_000_000 }), seed => {
      const vatNumbers = new Set<string>();
      for (const id of developerPresetIds) {
        const profile = createPresetProfile(id, { seed });
        expect(isSyntheticProfile(profile)).toBe(true);
        vatNumbers.add(profile.identity.vat_number);
        const taxCode = validateCodiceFiscale(profile.identity.tax_code);
        expect(taxCode.valid).toBe(true);
        if (profile.legal_form === 'individual') expect(profile.identity.tax_code.startsWith(SYNTHETIC_CF_SURNAME)).toBe(true);
        else expect(profile.identity.tax_code).toBe(profile.identity.vat_number);
        expect(profile.contacts.email.endsWith('.invalid')).toBe(true);
        if (profile.contacts.pec) expect(profile.contacts.pec.endsWith('.invalid')).toBe(true);
        expect(JSON.stringify(profile)).toContain('Sandbox');
      }
      expect(vatNumbers.size).toBe(developerPresetIds.length);
    }), { numRuns: 50 });
  });

  it('is deterministic per seed', () => {
    expect(createPresetProfile('srl', { seed: 7 })).toEqual(createPresetProfile('srl', { seed: 7 }));
    expect(createPresetProfile('srl', { seed: 7 }).identity.vat_number).not.toBe(createPresetProfile('srl', { seed: 8 }).identity.vat_number);
  });

  it('starts forfettario presets with an empty cockpit, asked later from the dashboard', () => {
    expect(pendingCockpitCards(createPresetProfile('forfettario_professional'))).toContain('activity');
    expect(createPresetProfile('forfettario_trader')).not.toHaveProperty('cockpit');
  });

  it('refuses unknown presets and bad seeds', () => {
    expect(() => createPresetProfile('srls' as never)).toThrow(RangeError);
    expect(() => createPresetProfile('srl', { seed: 0 })).toThrow(RangeError);
    expect(() => createPresetProfile('srl', { seed: 1.5 })).toThrow(RangeError);
  });
});
