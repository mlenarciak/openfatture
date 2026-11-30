import { describe, expect, it } from 'vitest';
import { FORFETTARIO_DEFAULTS, resolveRegisterSetting, UNCERTAINTY_REGISTER, uncertaintyChoicesSchema, uncertaintyIds, uncertaintyItem } from '../src/index.js';

describe('the uncertainty register (plan §3.9)', () => {
  it('lists U-01 to U-25 in order, each with IT and EN text', () => {
    expect(UNCERTAINTY_REGISTER.map(item => item.id)).toEqual([...uncertaintyIds]);
    expect(uncertaintyIds).toHaveLength(25);
    for (const item of UNCERTAINTY_REGISTER) {
      for (const text of [item.title, item.default, item.guard]) {
        expect(text.it.length, item.id).toBeGreaterThan(2);
        expect(text.en.length, item.id).toBeGreaterThan(2);
      }
      expect(item.title.it, item.id).not.toBe(item.title.en);
      expect(item.sources.length, item.id).toBeGreaterThan(0);
    }
    expect(() => uncertaintyItem('U-99' as never)).toThrow(RangeError);
  });

  it('marks the reviewer-unverified items and the item outside v1', () => {
    expect(UNCERTAINTY_REGISTER.filter(item => item.reviewer_unverified).map(item => item.id)).toEqual(['U-20', 'U-22', 'U-24']);
    expect(UNCERTAINTY_REGISTER.filter(item => item.status === 'out_of_v1').map(item => item.id)).toEqual(['U-15']);
  });

  it('has a default among its options for every setting, and none for U-22', () => {
    for (const item of UNCERTAINTY_REGISTER) {
      const setting = item.setting;
      if (!setting) continue;
      if (setting.default === null) { expect(['U-18', 'U-22'], item.id).toContain(item.id); continue; }
      if (setting.options.length > 0) expect(setting.options, item.id).toContain(setting.default);
      if (setting.location === 'profile') expect(setting.profile_pointer, item.id).toMatch(/^\//);
    }
    expect(uncertaintyItem('U-22').setting).toMatchObject({ location: 'profile', default: null });
  });

  it('agrees with the profile defaults of PR-08', () => {
    const profileDefault = (id: 'U-05' | 'U-19' | 'U-20' | 'U-23', key: 'eu_services_nature' | 'recharge_in_social_security_base' | 'eu_services_reverse_charge_note' | 'c67_on_business_invoices') => {
      expect(uncertaintyItem(id).setting).toMatchObject({ profile_pointer: `/forfettario/${key}`, default: FORFETTARIO_DEFAULTS[key] });
    };
    profileDefault('U-05', 'eu_services_nature');
    profileDefault('U-19', 'recharge_in_social_security_base');
    profileDefault('U-20', 'eu_services_reverse_charge_note');
    profileDefault('U-23', 'c67_on_business_invoices');
    // U-03 asks whether an absorbed duty is in the total: its own register option, never a /forfettario pointer.
    expect(uncertaintyItem('U-03').setting).toEqual({ location: 'register', options: ['not_included'], default: 'not_included' });
  });

  it('resolves register settings: the choice, else the regime default, with the verified flag', () => {
    expect(resolveRegisterSetting('U-02', undefined, 'RF19')).toEqual({ value: 'N2.2', is_default: true, verified_by_accountant: false });
    expect(resolveRegisterSetting('U-02', undefined, 'RF01')).toEqual({ value: 'N1', is_default: true, verified_by_accountant: false });
    expect(resolveRegisterSetting('U-04', { 'U-04': { value: 'exclude', verified_by_accountant: true } })).toEqual({ value: 'exclude', is_default: false, verified_by_accountant: true });
    expect(resolveRegisterSetting('U-01', { 'U-01': { value: 'keep_2026_wording' } })).toMatchObject({ is_default: true });
    expect(() => resolveRegisterSetting('U-19', undefined)).toThrow(RangeError);
  });

  it('accepts register choices only among the options, and verified toggles for any item', () => {
    expect(uncertaintyChoicesSchema.safeParse({ 'U-01': { value: 'dual_citation', verified_by_accountant: true, verified_at: '2026-12-15' }, 'U-19': { verified_by_accountant: true } }).success).toBe(true);
    const wrong = uncertaintyChoicesSchema.safeParse({ 'U-04': { value: 'sometimes' }, 'U-19': { value: true } });
    expect(wrong.success).toBe(false);
    expect(wrong.error!.issues.map(issue => [issue.path.join('/'), issue.message])).toEqual([['U-04/value', 'invalid_option'], ['U-19/value', 'invalid_option']]);
    expect(uncertaintyChoicesSchema.safeParse({ 'U-99': {} }).success).toBe(false);
  });
});
