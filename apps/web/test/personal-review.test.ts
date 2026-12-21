import { describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { identityStep, type ReviewState } from '../src/features/access/review-upload';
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

describe('hosted identity handoff', () => {
  const id = 'vfy_01JZ8X2Q4M7N3P5R6S7T8V9W0X';
  const url = 'https://verify.stripe.com/start/example#test_only';
  const pending: ReviewState = {
    object: 'vat_review', id, company: company.id, profile_version: 3, enabled: true, status: 'pending',
    identity_available: true, identity_pending: true, identity_started: true,
    can_withdraw: true, expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
  const handoff = (patch: Partial<ReviewState>) => identityStep(company.id, 3, id, { ...pending, ...patch });
  it('only a current and matching pending response can launch the hosted step', () => {
    expect(handoff({ capture_url: url })).toEqual({ status: 'capture', url });
    expect(handoff({})).toEqual({ status: 'processing' });
    for (const patch of [
      { company: 'other' }, { id: 'foreign' }, { enabled: false }, { profile_version: 4 }, { status: 'changed' as const },
      { identity_available: false }, { identity_pending: false }, { identity_started: false }, { can_withdraw: false },
      { expires_at: null }, { expires_at: 'yesterday' }, { expires_at: new Date(0).toISOString() },
    ]) expect(() => handoff({ ...patch, capture_url: url })).toThrow();
  });
  it('rejects adjacent origins, alternate paths, credentials and redirects', () => {
    for (const capture_url of [
      'http://verify.stripe.com/start/example', 'https://verify.stripe.com/start/', 'https://other.invalid/start/example',
      'https://verify.stripe.com/start/%2e%2e', 'https://verify.stripe.com.attacker.invalid/start/example',
      'https://verify.stripe.com@other.invalid/start/example', 'https://verify.stripe.com/start/example?next=x',
      'https://verify.stripe.com/start/' + 'a'.repeat(2048), 'javascript:example',
    ]) expect(() => handoff({ capture_url })).toThrow();
  });
  it('a completed response can only ask the app to refetch its own status', () => {
    for (const status of ['verified', 'rejected'] as const) {
      const completed = { status, identity_started: false, identity_pending: false, can_withdraw: false, expires_at: null };
      expect(handoff(completed)).toEqual({ status: 'finished' });
      expect(() => handoff({ ...completed, capture_url: url })).toThrow();
      expect(() => handoff({ ...completed, identity_pending: true })).toThrow();
    }
  });
});
