import { isSyntheticPartitaIva, isSyntheticProfile, SYNTHETIC_CF_SURNAME, validateCodiceFiscale, validatePartitaIva } from '@openfatture/domain';
import { when, type KeyValueStore } from '@openfatture/storage';
import { companyItem, type Company, type FiscalProfileRecord } from './entities.js';
import { keys } from './keys.js';
import { stampOf, type TenantScope } from './scope.js';
import type { Repository } from './index.js';
import type { UnitOfWork } from './unit-of-work.js';

/** The legacy operator ID and the SdICoop transmitter VAT identify the channel, never an invoice owner. */
export const directBindingKey = (scope: TenantScope) => keys.binding(scope, 'sdicoop', 'prod');
export interface DirectBinding {
  readonly company: Company;
  readonly profile: FiscalProfileRecord;
  readonly vat: string;
}

export function eligibleIdentity(scope: TenantScope, company?: Company, profile?: FiscalProfileRecord): boolean {
  if (scope.mode !== 'live' || !company || company.sandbox_only || company.account !== scope.account || company.id !== scope.company ||
      !profile?.livemode || profile.company !== scope.company || isSyntheticProfile(profile.profile)) return false;
  const { identity } = profile.profile;
  return identity.country === 'IT' && /^\d{11}$/.test(identity.vat_number) && validatePartitaIva(identity.vat_number).valid &&
    validateCodiceFiscale(identity.tax_code).valid && !isSyntheticPartitaIva(identity.tax_code) && !identity.tax_code.startsWith(SYNTHETIC_CF_SURNAME);
}

/** Never reveal somebody else's VAT claim. The worker rechecks this immediately before handoff. */
export async function activeDirectBinding(repository: Repository, kv: KeyValueStore, scope: TenantScope): Promise<DirectBinding | undefined> {
  if (scope.mode !== 'live') return undefined;
  const [company, profile, binding] = await Promise.all([
    repository.company(scope), repository.profile(scope), repository.read(scope, directBindingKey(scope)),
  ]);
  if (!company || !profile || !eligibleIdentity(scope, company, profile) || company.live_status !== 'active' ||
      company.live_adapter !== 'sdi-direct' || company.vat_verification.state !== 'verified' || !company.vat_verification.verified_at) return undefined;
  const { vat_number: vat, tax_code } = profile.profile.identity;
  if (!binding || binding.object !== 'sdicoop_binding' || binding.state !== 'active' || binding.vat !== vat ||
      binding.tax_code !== tax_code || binding.company !== scope.company || binding.account !== scope.account ||
      binding.verified_at !== company.vat_verification.verified_at) return undefined;
  const claim = await kv.get(keys.vatClaim(vat));
  return claim?.company === scope.company && claim.owner === scope.company ? { company, profile, vat } : undefined;
}

/** Binding changes always bump META. Fence both the administrative decision and the fiscal profile. */
export function fenceDirectBinding(unit: UnitOfWork, scope: TenantScope, bound: DirectBinding) {
  unit.check(keys.company(scope), when.eq('version', bound.company.version), 'version');
  unit.check(keys.profile(scope), when.eq('version', bound.profile.version), 'version');
}

/**
 * Operator-only, after manual verification of the account, identity and mandate. No public activation route.
 * Suspension keeps the VAT claim so a second company cannot take over historical or delayed files.
 */
export async function changeDirectBinding(repository: Repository, scope: TenantScope, input: {
  action: 'activate' | 'suspend' | 'resume'; vat: string; taxCode: string; evidenceSha256: string;
  companyVersion: number; profileVersion: number;
}, now = new Date()): Promise<void> {
  if (scope.mode !== 'live' || !/^[0-9a-f]{64}$/.test(input.evidenceSha256)) throw new Error('Review evidence required');
  const [company, profile, existing] = await Promise.all([
    repository.company(scope), repository.profile(scope), repository.read(scope, directBindingKey(scope)),
  ]);
  if (!company || !profile || !eligibleIdentity(scope, company, profile) || input.vat !== profile.profile.identity.vat_number ||
      input.taxCode !== profile.profile.identity.tax_code || company.version !== input.companyVersion || profile.version !== input.profileVersion) {
    throw new Error('Company or fiscal profile does not match the reviewed live identity');
  }
  const first = input.action === 'activate';
  const preverified = first && company.vat_verification.state === 'verified'
    && (company.vat_verification.method === 'operator_kyc' || company.vat_verification.method === 'document_selfie') && !!company.vat_verification.verified_at;
  if (first ? (existing || company.live_status !== 'inactive' || company.live_adapter || (!preverified && company.vat_verification.state !== 'unverified'))
            : (company.live_adapter !== 'sdi-direct' || existing?.object !== 'sdicoop_binding' || existing.company !== scope.company ||
              existing.account !== scope.account || existing.vat !== input.vat || existing.tax_code !== input.taxCode ||
              existing.state !== company.live_status || company.live_status !== (input.action === 'resume' ? 'suspended' : 'active'))) {
    throw new Error('Unexpected provider or binding state');
  }
  const at = now.toISOString();
  const state = input.action === 'suspend' ? 'suspended' : 'active';
  const unit = repository.unitOfWork(scope, { type: 'system', name: 'sdicoop-verification' }, { administer: 'company' });
  unit.check(keys.profile(scope), when.eq('version', profile.version), 'version');
  if (preverified) unit.check(keys.vatClaim(input.vat), when.eq('owner', scope.company), 'vat_claim');
  else if (first) {
    unit.check(keys.verification(scope, scope.company), when.itemAbsent, 'review');
    unit.put({ ...keys.vatClaim(input.vat), company: scope.company, owner: scope.company }, { when: when.itemAbsent, label: 'vat_claim' });
  }
  const verified_at = first && !preverified ? at : company.vat_verification.verified_at!;
  unit.put(companyItem(scope, {
    ...company, live_status: state, live_adapter: 'sdi-direct', version: company.version + 1, updated: at,
    vat_verification: { state: 'verified', method: company.vat_verification.method === 'document_selfie' ? 'document_selfie' : 'operator_kyc', verified_at },
  }), { when: when.eq('version', company.version), label: 'version' });
  const decision = { state, verified_at, evidence_sha256: input.evidenceSha256, updated: at };
  if (first) {
    unit.put({
      ...directBindingKey(scope), tenant: stampOf(scope), object: 'sdicoop_binding', account: scope.account, company: scope.company,
      vat: input.vat, tax_code: input.taxCode, ...decision,
    }, { when: when.itemAbsent, label: 'binding' });
  } else {
    unit.update(directBindingKey(scope), { set: decision }, { when: when.eq('state', company.live_status), label: 'binding' });
  }
  await unit.commit({
    event: { type: 'company.updated', object: { object: 'company', id: scope.company, live_status: state, live_adapter: 'sdi-direct' } },
    audit: { action: 'sdicoop.' + input.action, target: scope.company, details: { evidence_sha256: input.evidenceSha256, profile_version: profile.version } },
  });
}
