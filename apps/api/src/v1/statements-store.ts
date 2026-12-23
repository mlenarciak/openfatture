import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { cents, damaged, eur, notFound } from './collections-balance.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { movement, movementId, type Movement, type MovementInput } from './statements-schema.js';

export const conflict = () => new ProblemError('statement_conflict');
export function author({ actor }: CompanyAccess) {
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  return { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
}
export function reviewed(value: Omit<Movement, 'review_sha256'>) {
  return movement.parse({ ...value, review_sha256: sha256(canonical(value)) });
}
export function checkMovement(scope: TenantScope, raw: Item) {
  const row = movement.parse(raw);
  const { review_sha256, ...rest } = row;
  const amount = cents(row.amount);
  const matched = cents(row.matched);
  const excluded = row.state === 'excluded';
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'STM', row.id).sk ||
      row.date > todayInRome(new Date(row.created)) || row.amount !== eur(amount) || row.review_sha256 !== sha256(canonical(rest)) ||
      (row.version === 0) !== (row.previous_sha256 === null) || (row.version === 0 && row.state !== 'unmatched') ||
      matched < 0n || matched > amount || row.matched !== eur(matched) || row.remaining !== eur(amount - matched) ||
      (excluded ? matched !== 0n : row.state !== (matched === 0n ? 'unmatched' : matched === amount ? 'matched' : 'partial'))) throw damaged();
  return row;
}
export async function readMovement(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'STM', id);
  if (!raw) throw notFound();
  return checkMovement(scope, raw);
}
export async function importMovement(storage: Storage, access: CompanyAccess, input: MovementInput, now: Date) {
  const { scope } = access;
  const repo = storage.repository;
  const actor = author(access);
  const reference = keys.statementReference(scope, sha256(canonical([input.account, input.reference_sha256])));
  const amount = eur(cents(input.amount));
  // Overlapping statements can contain the same booking. Keep the first evidence digest and importer.
  const again = async () => {
    const claim = await repo.read(scope, reference);
    if (!claim) return;
    if (!movementId.safeParse(claim.id).success) throw damaged();
    const raw = await repo.entity(scope, 'STM', String(claim.id));
    if (!raw) throw damaged();
    const row = checkMovement(scope, raw);
    if (row.account !== input.account || row.reference_sha256 !== input.reference_sha256) throw damaged();
    if (row.date !== input.date || row.direction !== input.direction || row.amount !== amount) throw conflict();
    return { data: row, created: false };
  };
  const existing = await again();
  if (existing) return existing;
  if (input.date > todayInRome(now) || input.evidence_sha256 === input.reference_sha256) throw conflict();
  const id = 'stm_' + ulid(now.getTime());
  const row = reviewed({
    object: 'statement_movement', company: scope.company, livemode: scope.mode === 'live', id, ...input, amount, actor,
    created: now.toISOString(), state: 'unmatched', matched: '0.00', remaining: amount, version: 0, previous_sha256: null,
  });
  const tenant = stampOf(scope);
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.put({ ...keys.entity(scope, 'STM', id), tenant, ...row }, { when: when.itemAbsent });
  unit.put({ ...reference, tenant, id }, { when: when.itemAbsent, label: 'reference' });
  try {
    await unit.commit({ event: { type: 'statement.imported', object: { id } },
      audit: { action: 'statement.imported', target: id } });
    return { data: row, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await again();
    if (winner) return winner;
    throw conflict();
  }
}
