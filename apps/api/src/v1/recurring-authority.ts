import { when } from '@openfatture/storage';
import { keys, type Company, type CompanyMember, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { digestOf } from './commercial.js';
import type { Stored } from './recurring-schema.js';

/** Grant only the reviewed terms for this company, mode and owner membership. Deregistration
 * and suspension change company META. Changing or rejoining the membership invalidates the grant. */
export function authority(row: Stored, company: Company, owner: CompanyMember) {
  return digestOf({ account: company.account, company: company.id, version: company.version, livemode: row.livemode,
    id: row.id, review_sha256: row.review_sha256, owner: owner.subject, created: owner.created, membership: owner.version ?? null, role: owner.role });
}

export function eligible(company: Company, scope: TenantScope) {
  return company.id === scope.company && company.account === scope.account &&
    (scope.mode === 'test' || (!company.sandbox_only && company.live_status === 'active' &&
      company.live_adapter === 'sdi-direct' && company.vat_verification.state === 'verified' && !!company.vat_verification.verified_at));
}

export function fenceOwner(unit: UnitOfWork, scope: TenantScope, owner: CompanyMember, company: Company) {
  unit.check(keys.company(scope), when.eq('version', company.version), 'company');
  unit.check(keys.companyMember(scope, owner.subject), when.and(
    when.eq('role', 'owner'), when.eq('subject', owner.subject), when.eq('created', owner.created),
    owner.version ? when.eq('version', owner.version) : when.notExists('version'),
    when.notExists('access_expires_at'), when.notExists('scopes'),
  ), 'owner');
}
