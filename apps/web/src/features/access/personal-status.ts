import { isSyntheticPartitaIva, SYNTHETIC_CF_SURNAME, validateCodiceFiscale, validatePartitaIva } from '@openfatture/domain/identifiers';
import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { getConfig } from '@/config';
import { isCompany } from '../onboarding/company-model';
import type { ReviewState } from './review-upload';
import type { Membership } from './rights';

type Company = components['schemas']['Company'];
type Profile = components['schemas']['FiscalProfile'];
type Binding = components['schemas']['ReceivingRoute'];
export type PersonalStatus = { company: Company; activated?: string; fiscal: Profile; review?: ReviewState; stage: 'prepare' | 'verified' | 'retry' | 'pending' | 'active' | 'blocked' | 'unsupported' };

export function personalStatus(owner: Membership, company: Company, fiscal: Profile, binding?: Binding): PersonalStatus | undefined {
  if (owner.role !== 'owner' || owner.sandbox_only !== false || company.sandbox_only !== false ||
      owner.account !== company.account || owner.id !== company.id || company.id !== fiscal.company ||
      company.object !== 'company' || fiscal.object !== 'fiscal_profile' || fiscal.livemode !== true ||
      !Number.isSafeInteger(fiscal.version) || fiscal.version < 1) return;
  const { profile } = fiscal;
  const result = (stage: PersonalStatus['stage']) => ({ company, fiscal, stage });
  // Company mandates follow the operator process. Personal document review is never available to them.
  if (isCompany(profile) && company.live_status === 'active') {
    const { vat_number, tax_code, country } = profile.identity;
    if (owner.live_status !== 'active' || company.live_adapter !== 'sdi-direct' || country !== 'IT' ||
        company.vat_verification.state !== 'verified' || company.vat_verification.method !== 'operator_kyc' ||
        !company.vat_verification.verified_at || !validatePartitaIva(vat_number).valid || isSyntheticPartitaIva(vat_number) ||
        tax_code.length !== 11 || !validateCodiceFiscale(tax_code).valid || isSyntheticPartitaIva(tax_code) ||
        !profile.identity.name.denomination || !profile.ordinario ||
        binding?.object !== 'receiving_route' || binding.company !== company.id || binding.livemode !== true ||
        binding.profile_version !== fiscal.version || binding.profile_vat_number !== vat_number ||
        binding.verified_at !== company.vat_verification.verified_at || !binding.activated_at ||
        !binding.activation_evidence_recorded || (binding.state !== 'ready' && binding.state !== 'unavailable')) return result('blocked');
    // Sending and address registration are separate. A missing recipient code leaves receiving unavailable.
    return { ...result('active'), activated: binding.activated_at };
  }
  if (profile.tax_regime !== 'RF19' || profile.segment !== 'forfettario' || profile.legal_form !== 'individual') return result('unsupported');
  const { country, vat_number, tax_code } = profile.identity;
  if (country !== 'IT' || !validatePartitaIva(vat_number).valid || isSyntheticPartitaIva(vat_number) ||
      tax_code.length !== 16 || !validateCodiceFiscale(tax_code).valid || tax_code.startsWith(SYNTHETIC_CF_SURNAME)) return result('blocked');
  const vat = company.vat_verification.state;
  const status = company.live_status;
  if (status !== owner.live_status || status === 'suspended') return result('blocked');
  if (status === 'inactive' && company.live_adapter === null && vat === 'verified') return result('verified');
  if (status === 'inactive' && company.live_adapter === null && vat === 'rejected') return result('retry');
  if (status === 'active' && company.live_adapter === 'sdi-direct' && vat === 'verified') return result('active');
  if (status === 'inactive' && company.live_adapter === null && vat === 'unverified') return result('prepare');
  if (status === 'pending_provider' || vat === 'pending') return result('pending');
  return result('blocked');
}

export async function inspectPersonal(owner: Membership, signal?: AbortSignal) {
  const api = boundV1(owner.id, 'live');
  const [company, fiscal] = await Promise.all([
    unwrap(api.GET('/v1/company', { signal })),
    unwrap(api.GET('/v1/company/profile', { params: { query: { mode: 'live' } }, signal })),
  ]);
  const binding = owner.role === 'owner' && company.live_status === 'active' && owner.live_status === 'active' &&
    company.live_adapter === 'sdi-direct' && company.id === owner.id && fiscal.company === owner.id &&
    isCompany(fiscal.profile) ? await unwrap(api.GET('/v1/receiving_route', { signal })) : undefined;
  const status = personalStatus(owner, company, fiscal, binding);
  const enabled = !!getConfig().reviewUploadOrigin;
  if (!status || company.live_status !== 'inactive' ||
      (status.stage !== 'pending' && (!enabled || !['prepare', 'retry'].includes(status.stage)))) return status ?? null;
  const review = await unwrap(api.GET('/v1/company/vat_review', { signal }));
  if (review.object !== 'vat_review' || review.company !== company.id || review.profile_version !== fiscal.version ||
      (review.status === 'pending' && status.stage !== 'pending') || review.status === 'verified') return null;
  if (review.can_withdraw && !review.id) return null;
  if ((!review.enabled || !enabled) && !review.can_withdraw) return status;
  const retry = ['expired', 'changed', 'rejected'].includes(review.status);
  if (status.stage === 'pending' && !retry && review.status !== 'pending') return null;
  return { ...status, review, ...(retry ? { stage: 'retry' as const } : {}) };
}

/** Deliberately omit the profile, tax IDs, name, contact details, account credentials and documents. */
export function referenceFor({ stage, company, fiscal }: PersonalStatus) {
  if (stage !== 'prepare') throw new Error('ineligible_reference');
  return { object: 'personal_review_reference.v1', account: company.account, company: company.id, profileVersion: fiscal.version };
}
