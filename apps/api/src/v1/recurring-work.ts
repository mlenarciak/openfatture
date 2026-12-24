import { todayInRome } from '@openfatture/domain';
import { when, type Key } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type UnitOfWork } from '../repo/index.js';
import { scheduledSource } from '../repo/recurring-queue.js';
import { digestOf } from './commercial.js';
import { ProblemError } from './errors/problem.js';
import type { DraftAccess } from './invoices.js';
import { materialize } from './recurring-actions.js';
import { fenceOwner } from '../repo/owner.js';
import { authority, eligible } from './recurring-authority.js';
import type { Readers } from './recurring-plan.js';
import { advance, type Reason, type Stored } from './recurring-schema.js';
import { checked, save } from './recurring-store.js';

const actor = { type: 'system', name: 'recurring-drafts' } as const;
const publicActor = { type: 'system', id: actor.name } as const;
const permanent = new Set(['recurrence_conflict', 'resource_not_found', 'invoice_not_adjustable', 'validation_failed', 'payload_too_large', 'permission_denied']);
type Result = 'drafted' | 'held' | 'stale';

/** The global index contains only a key. Never derive authority or the occurrence from its projection. */
export async function dueDraft(storage: Storage, readers: Readers, key: Key, now: () => Date): Promise<Result> {
  const repo = storage.repository;
  const { company, scope, raw } = await scheduledSource(repo, key);
  if (!raw) return 'stale';
  const row = checked(scope, raw);
  const grant = row.automation;
  if (grant?.status !== 'enabled' || row.status !== 'active' || !row.next?.draft_on) return 'stale';
  const at = now();
  const today = todayInRome(at);
  if (row.next.draft_on > today) return 'stale';
  const stamp = { actor: publicActor, at: at.toISOString() };
  const finish = (unit: UnitOfWork, updated: Stored) => {
    save(unit, scope, updated);
    unit.put({ ...keys.recurrenceStep(scope, row.id, row.version), tenant: stampOf(scope),
      fingerprint: digestOf({ worker: actor.name, occurrence: row.next!.occurrence_key, state_sha256: row.state_sha256 }) },
    { when: when.itemAbsent, label: 'step' });
  };
  const hold = async (reason: Reason): Promise<Result> => {
    const unit = repo.unitOfWork(scope, actor, company.sandbox_only ? { sandbox: true } : {});
    const result = advance({ ...row, status: 'paused', version: row.version + 1, updated: stamp,
      automation: { ...grant, status: 'held', reason } });
    finish(unit, { ...result, request_sha256: row.request_sha256 });
    await unit.commit({ event: { type: 'recurring_invoice.held', object: { id: row.id } },
      audit: { action: 'recurring_invoice.held', target: row.id, details: { reason, version: result.version } } });
    return 'held';
  };
  try {
    if (row.next.draft_on < today) return await hold('missed_date');
    if (company.version !== grant.company_version || !eligible(company, scope)) return await hold('company_changed');
    const owner = await repo.companyMember(scope, grant.owner);
    if (!owner || owner.role !== 'owner' || owner.scopes || owner.access_expires_at ||
        authority(row, company, owner) !== grant.authority_sha256) return await hold('owner_changed');
    // Direct company activation is verified when granting. Binding changes bump company.version.
    // The company and the exact membership are checked again in the invoice transaction.
    const access: DraftAccess = { scope, actor, company, mode: scope.mode,
      subject: { kind: 'person', mode: scope.mode, role: owner.role } };
    try {
      await materialize(readers, access, row, today, stamp, 'it', (unit, updated) => {
        fenceOwner(unit, scope, owner, company);
        finish(unit, updated);
      });
      return 'drafted';
    } catch (error) {
      // A retryable provider or storage failure leaves the due key intact.
      if (!(error instanceof ProblemError) || !permanent.has(error.code)) throw error;
      return await hold('terms_changed');
    }
  } catch (error) {
    // A competing cancellation, manual action or worker may have consumed this version.
    // If only the grant changed, a new pass will read it and place the schedule on hold.
    if (error instanceof UnitOfWorkConflict) {
      const current = await repo.entity(scope, 'RCR', row.id);
      if (current && checked(scope, current).version !== row.version) return 'stale';
    }
    throw error;
  }
}
