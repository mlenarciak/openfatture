import { describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { personalStatus, referenceFor } from '../src/features/access/personal-status';
import type { Membership } from '../src/features/access/rights';
import type { components } from '../src/api/v1-schema';

type Company = components['schemas']['Company'];
type Profile = components['schemas']['FiscalProfile'];
const owner: Membership = { role: 'owner', account: 'account', id: 'company', display_name: 'Example', live_status: 'inactive', sandbox_only: false };
const company: Company = { ...owner, object: 'company', live_adapter: null, vat_verification: { state: 'unverified' }, created: '', updated: '' };
const sample = createPresetProfile('forfettario_professional');
const fiscal = {
  object: 'fiscal_profile', company: owner.id, livemode: true, version: 3, pending_cockpit_cards: [], uncertain_settings: [], updated: '',
  profile: { ...sample, identity: { ...sample.identity, vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' } },
} as Profile;

describe('instant company checks for the RF19 owner', () => {
  it('only exports a reference, never fiscal details or permissions', () => {
    const status = personalStatus(owner, company, fiscal)!;
    expect(referenceFor(status)).toEqual({ object: 'personal_review_reference.v1', company: owner.id, account: owner.account, profileVersion: 3 });
    for (const patch of [{ account: 'wrong' }, { id: 'wrong' }, { sandbox_only: true }, { role: 'admin' as const }]) {
      expect(personalStatus({ ...owner, ...patch }, company, fiscal)).toBeUndefined();
    }
    expect(personalStatus(owner, company, { ...fiscal, version: 0 })).toBeUndefined();
    expect(personalStatus(owner, company, { ...fiscal, profile: sample as Profile['profile'] })?.stage).toBe('blocked');
  });
  it('requires an active, verified direct adapter and matching owner status', () => {
    const active: Company = { ...company, live_status: 'active', live_adapter: 'sdi-direct', vat_verification: { state: 'verified' } };
    const inspect = (data: Company) => personalStatus({ ...owner, live_status: 'active' }, data, fiscal)!;
    expect(inspect(active).stage).toBe('active');
    expect(() => referenceFor(inspect(active))).toThrow();
    expect(personalStatus(owner, active, fiscal)?.stage).toBe('blocked');
    for (const patch of [{ live_adapter: 'aruba' }, { live_status: 'suspended' }, { vat_verification: { state: 'unverified' } },
      { live_adapter: null }, { vat_verification: { state: 'rejected' } }] as const) {
      expect(inspect({ ...active, ...patch }).stage).toBe('blocked');
    }
  });
});

describe('existing company mandates', () => {
  const ordinary = createPresetProfile('srl');
  const vat = '12345678903';
  const record = { ...fiscal, profile: { ...ordinary, identity: { ...ordinary.identity, vat_number: vat, tax_code: vat } } } as Profile;
  const at = '2026-12-10T10:00:00.000Z';
  const business = { ...owner, live_status: 'active' as const };
  const enabled: Company = { ...company, live_status: 'active', live_adapter: 'sdi-direct',
    vat_verification: { state: 'verified', method: 'operator_kyc', verified_at: at } };
  type Route = components['schemas']['ReceivingRoute'];
  const mandate = { object: 'receiving_route', company: record.company, livemode: true, profile_version: 3,
    profile_vat_number: vat, verified_at: at, activated_at: at, activation_evidence_recorded: true, state: 'ready' } as Route;
  it('requires active binding evidence, separately from receipt registration and personal review', () => {
    const active = personalStatus(business, enabled, record, mandate)!;
    expect(active).toMatchObject({ stage: 'active', activated: at });
    expect(() => referenceFor(active)).toThrow();
    expect(personalStatus(business, enabled, record, { ...mandate, state: 'unavailable', recipient_code: null })?.stage).toBe('active');
    expect(personalStatus(owner, company, record)?.stage).toBe('unsupported');
    expect(personalStatus(business, enabled, record)?.stage).toBe('blocked');
    for (const patch of [{ profile_version: 4 }, { company: 'other' }, { livemode: false }, { profile_vat_number: '01234567897' },
      { state: 'inactive' }, { activated_at: null }, { verified_at: null }, { activation_evidence_recorded: false }] as const) {
      expect(personalStatus(business, enabled, record, { ...mandate, ...patch })?.stage).toBe('blocked');
    }
    for (const patch of [{ live_adapter: 'manual' }, { vat_verification: { state: 'pending' } },
      { vat_verification: { state: 'verified', verified_at: at, method: 'pec_challenge' } }] as const) {
      expect(personalStatus(business, { ...enabled, ...patch }, record, mandate)?.stage).toBe('blocked');
    }
    expect(personalStatus(business, enabled, { ...record, profile: ordinary as Profile['profile'] }, mandate)?.stage).toBe('blocked');
    expect(personalStatus({ ...business, role: 'admin' }, enabled, record, mandate)).toBeUndefined();
  });
});
