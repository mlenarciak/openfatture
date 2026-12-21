import { isSyntheticPartitaIva, SYNTHETIC_CF_SURNAME, validateCodiceFiscale, validatePartitaIva } from '@openfatture/domain/identifiers';
import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { getConfig } from '@/config';
import type { ReviewState } from './review-upload';
import type { Membership } from './rights';

type Company = components['schemas']['Company'];
type Profile = components['schemas']['FiscalProfile'];
export type PersonalStatus = { company: Company; fiscal: Profile; review?: ReviewState; stage: 'prepare' | 'verified' | 'retry' | 'pending' | 'active' | 'blocked' | 'unsupported' };

export function personalStatus(owner: Membership, company: Company, fiscal: Profile): PersonalStatus | undefined {
  if (owner.role !== 'owner' || owner.sandbox_only !== false || company.sandbox_only !== false ||
      owner.account !== company.account || owner.id !== company.id || company.id !== fiscal.company ||
      company.object !== 'company' || fiscal.object !== 'fiscal_profile' || fiscal.livemode !== true ||
      !Number.isSafeInteger(fiscal.version) || fiscal.version < 1) return;
  const { profile } = fiscal;
  const result = (stage: PersonalStatus['stage']) => ({ company, fiscal, stage });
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
  const status = personalStatus(owner, company, fiscal);
  const enabled = !!getConfig().reviewUploadOrigin;
  if (!status || company.live_status !== 'inactive' ||
      (status.stage !== 'pending' && (!enabled || !['prepare', 'retry'].includes(status.stage)))) return status ?? null;
  const review = await unwrap(api.GET('/v1/company/vat_review', { signal }));
  if (review.object !== 'vat_review' || review.company !== company.id || review.profile_version !== fiscal.version ||
      (review.status === 'pending' && status.stage !== 'pending') || review.status === 'verified') return null;
  if (review.capture_url !== undefined || (review.can_withdraw && !review.id)
    || (review.identity_pending && (!review.can_withdraw || review.status !== 'pending'))
    || (review.identity_started && !review.identity_pending)) return null;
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
