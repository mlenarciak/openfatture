import type { z } from 'zod';
import { when } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { cents, conflict, damaged, eur, inspectBalance, kindOf } from './collections-balance.js';
import {
  collectionState, holdEvent, paymentId, paymentRecord, type holdInput, type Payment, type PaymentInput,
} from './collections-schema.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';

export function checkPayment(scope: TenantScope, raw: unknown) {
  const row = paymentRecord.parse(raw);
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || row.side !== kindOf(row.document) ||
      cents(row.amount) <= 0n || (row.action === 'record' ? row.reverses || row.reason : !row.reverses || !row.reason)) throw damaged();
  return row;
}
function identity({ actor }: CompanyAccess) {
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  return { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
}
async function find(storage: Storage, scope: TenantScope, id: string, document: string) {
  const stored = await storage.repository.entity(scope, 'PAY', id);
  if (!stored) throw conflict();
  const row = checkPayment(scope, stored);
  if (row.id !== id || row.document !== document) throw conflict();
  return row;
}

export async function postPayment(storage: Storage, access: CompanyAccess, id: string, input: PaymentInput, now: Date) {
  const { scope } = access;
  const repo = storage.repository;
  const actor = identity(access);
  const reference = keys.paymentReference(scope, input.reference);
  const request = sha256(canonical({ actor, document: id, input }));
  const again = async () => {
    const prior = await repo.read(scope, reference);
    if (!prior) return;
    if (prior.request_sha256 !== request || !paymentId.safeParse(prior.id).success) throw conflict();
    const row = await find(storage, scope, String(prior.id), id);
    if (row.reference !== input.reference || row.actor.id !== actor.id || row.actor.type !== actor.type) throw damaged();
    return { created: false, data: row };
  };
  const existing = await again();
  if (existing) return existing;
  const { data, fence, stateKey, condition } = await inspectBalance(storage, scope, id, now);
  const retryOrFail = async () => {
    const retry = await again();
    if (retry) return retry;
    throw conflict();
  };
  if (input.balance_token !== data.balance_token) return retryOrFail();
  if (input.date < data.date || input.date > todayInRome(now)) throw conflict();
  const reverse = input.action === 'reverse';
  let prior: Payment | undefined;
  if (reverse) {
    prior = await find(storage, scope, input.reverses!, id);
    if (prior.action !== 'record' || input.date < prior.date) throw conflict();
  }
  const amount = cents(prior?.amount ?? input.amount!);
  const paid = cents(data.paid) + (reverse ? -amount : amount);
  if (paid < 0n || (!reverse && (data.hold || data.credit_review || amount > cents(data.remaining)))) throw conflict();
  const net = cents(data.payable) - cents(data.credited) - paid;
  const version = data.version + 1;
  const created = now.toISOString();
  const tenant = stampOf(scope);
  const row = paymentRecord.parse({
    object: 'payment', id: 'pay_' + ulid(now.getTime()), company: scope.company, document: id, livemode: data.livemode,
    side: data.side, version, actor, created, action: input.action, amount: eur(amount), method: prior?.method ?? input.method,
    reference: input.reference, date: input.date, reverses: prior?.id ?? null, reason: input.reason ?? null,
    balance_after: eur(net > 0n ? net : 0n),
  });
  const state = collectionState.parse({ object: 'collection', document: id, version, paid: eur(paid), hold: data.hold, updated: created });
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  fence(unit);
  unit.put({ ...stateKey, tenant, ...state }, { when: condition, label: 'version' });
  unit.put({ ...keys.entity(scope, 'PAY', row.id), tenant, ...row }, { when: when.itemAbsent });
  unit.put({ ...keys.paymentByVersion(scope, id, version), tenant, ...row }, { when: when.itemAbsent });
  unit.put({ ...reference, tenant, id: row.id, request_sha256: request }, { when: when.itemAbsent, label: 'reference' });
  if (prior) {
    // A real return is another cash movement. A clerical correction must not strand a matched statement.
    if (input.reason !== 'returned') unit.check(keys.statementCash(scope, prior.id),
      when.or(when.itemAbsent, when.eq('matched', '0.00')), 'statement');
    unit.check(keys.entity(scope, 'PAY', prior.id), when.and(when.eq('version', prior.version), when.eq('document', id)), 'payment');
    unit.put({ ...keys.paymentReversal(scope, prior.id), tenant, id: row.id, document: id }, { when: when.itemAbsent, label: 'reversal' });
  }
  try {
    const type = reverse ? 'payment.reversed' : 'payment.created';
    await unit.commit({ event: [{ type, object: { id: row.id, document: id, version } },
      { type: data.side === 'receivable' ? 'receivable.updated' : 'payable.updated', object: { id, version } }],
      audit: { action: type, target: id, details: { payment: row.id, reverses: row.reverses, version } } });
    return { created: true, data: row };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    return retryOrFail();
  }
}

export async function setHold(storage: Storage, access: CompanyAccess, id: string, input: z.output<typeof holdInput>, now: Date) {
  const { scope } = access;
  const repo = storage.repository;
  const actor = identity(access);
  const request = sha256(canonical({ actor, id, input }));
  const { data, fence, stateKey, condition } = await inspectBalance(storage, scope, id, now);
  const again = async () => {
    const current = await repo.read(scope, stateKey);
    if (current?.hold_request !== request || typeof current.version !== 'number') throw conflict();
    const stored = await repo.read(scope, keys.collectionChange(scope, id, current.version));
    const event = holdEvent.parse(stored);
    if (event.document !== id || event.reason !== input.reason || event.version !== current.version ||
      event.company !== scope.company || event.livemode !== data.livemode) throw damaged();
    return event;
  };
  if (data.balance_token !== input.balance_token) return again();
  if (input.reason === data.hold || (input.reason && cents(data.remaining) === 0n)) throw conflict();
  const version = data.version + 1;
  const created = now.toISOString();
  const tenant = stampOf(scope);
  const event = holdEvent.parse({ object: 'collection_hold', document: id, actor, company: scope.company,
    livemode: data.livemode, reason: input.reason, version, created });
  const state = collectionState.parse({ object: 'collection', document: id, version, paid: data.paid, hold: input.reason, updated: created });
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  fence(unit);
  unit.put({ ...stateKey, tenant, ...state, hold_request: request }, { when: condition, label: 'version' });
  unit.put({ ...keys.collectionChange(scope, id, version), tenant, ...event }, { when: when.itemAbsent });
  const type = input.reason ? 'collection.held' : 'collection.released';
  try {
    await unit.commit({ event: [{ type, object: { id, version } },
      { type: data.side === 'receivable' ? 'receivable.updated' : 'payable.updated', object: { id, version } }],
      audit: { action: type, target: id, details: { version, reason: input.reason } } });
    return event;
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    return again();
  }
}
