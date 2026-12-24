import { when } from '@openfatture/storage';
import type { Company, CompanyMember } from './entities.js';
import { keys } from './keys.js';
import type { TenantScope } from './scope.js';
import type { UnitOfWork } from './unit-of-work.js';

/** Rejoining with the same subject must not reactivate an old personal authorization. */
export function ownerCondition(owner: CompanyMember) {
  return when.and(
    when.eq('role', 'owner'), when.eq('subject', owner.subject), when.eq('created', owner.created),
    owner.version ? when.eq('version', owner.version) : when.notExists('version'),
    when.notExists('access_expires_at'), when.notExists('scopes'),
  );
}

export function fenceOwner(unit: UnitOfWork, scope: TenantScope, owner: CompanyMember, company: Company) {
  unit.check(keys.company(scope), when.eq('version', company.version), 'company');
  unit.check(keys.companyMember(scope, owner.subject), ownerCondition(owner), 'owner');
}
