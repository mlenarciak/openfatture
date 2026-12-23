import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { damaged, notFound } from './collections-balance.js';
import { author, changed, digestOf, inspectMessage } from './communications-preview.js';
import { message, messageId, type Message, type Prepare, type Report } from './communications-schema.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { digest } from './invoice-files.js';

export function checkKind(access: CompanyAccess, kind: Message['kind']) {
  if (kind === 'reminder') requirePermission(access.subject, 'collections.read');
}

async function memberGuard(storage: Storage, access: CompanyAccess, unit: UnitOfWork) {
  const { actor, scope, subject } = access;
  if (actor.type !== 'user' || subject.kind !== 'person' || subject.account_role) return;
  const member = await storage.repository.companyMember(scope, actor.subject);
  if (!member || member.role !== subject.role || digestOf(member.scopes) !== digestOf(subject.scopes)) throw new ProblemError('permission_denied');
  unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('role', member.role), when.eq('created', member.created),
    member.version ? when.eq('version', member.version) : when.notExists('version')), 'author');
}

export async function readMessage(storage: Storage, scope: TenantScope, invoice: string, id: string) {
  const raw = await storage.repository.entity(scope, 'MAIL', id);
  if (!raw) throw notFound();
  const data = message.parse(raw);
  if (data.invoice !== invoice || data.company !== scope.company || data.livemode !== (scope.mode === 'live') || data.id !== id) throw notFound();
  const last = data.observations.at(-1);
  if (data.version !== data.observations.length + 1 || data.status !== (last?.status ?? (data.livemode ? 'prepared' : 'captured')) ||
      data.observations.some((entry, index) => entry.version !== index + 2)) throw damaged();
  return { data, token: digest.parse(raw.review_token) };
}

export async function listedMessage(storage: Storage, scope: TenantScope, pointer: Item, kind: Message['kind'], invoice?: string) {
  const id = messageId.parse(pointer.message);
  if (typeof pointer.invoice !== 'string' || (invoice && invoice !== pointer.invoice)) throw damaged();
  const key = invoice ? keys.communication(scope, invoice, kind, id) : keys.testMail(scope, kind, id);
  if (pointer.sk !== key.sk || (!invoice && scope.mode !== 'test')) throw damaged();
  const { data } = await readMessage(storage, scope, pointer.invoice, id);
  if (data.kind !== kind) throw damaged();
  return data;
}

async function again(storage: Storage, access: CompanyAccess, id: string, request: string) {
  const { scope } = access;
  const retry = await storage.repository.read(scope, keys.communicationRetry(scope, request));
  if (!retry) return;
  const { data } = await readMessage(storage, scope, id, messageId.parse(retry.message));
  checkKind(access, data.kind);
  return { created: false, data };
}

export async function prepare(storage: Storage, access: CompanyAccess, id: string, input: Prepare, now: Date) {
  const { scope, actor } = access;
  const { kind, language } = input;
  checkKind(access, kind);
  const request = digestOf(['prepare', author(access), id, input]);
  const repeat = () => again(storage, access, id, request);
  const prior = await repeat();
  if (prior) return prior;
  const result = await inspectMessage(storage, access, id, { kind, language }, now);
  const current = result.data;
  if (!result.commit || !current.content || current.review_token !== input.review_token) {
    const retried = await repeat();
    if (retried) return retried;
    throw changed();
  }
  const created = now.toISOString();
  const data = message.parse({ ...current, object: 'communication', id: 'msg_' + ulid(now.getTime()),
    version: 1, created, actor: author(access), observations: [], delivery_verified: false,
    status: current.livemode ? 'prepared' : 'captured' });
  const unit = storage.repository.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  await memberGuard(storage, access, unit);
  const { daily, quota, count } = result.commit(unit);
  const tenant = stampOf(scope);
  const link = { tenant, invoice: id, message: data.id };
  unit.put({ ...keys.entity(scope, 'MAIL', data.id), tenant, ...data, review_token: current.review_token }, { when: when.itemAbsent });
  unit.put({ ...keys.communication(scope, id, kind, data.id), ...link }, { when: when.itemAbsent });
  if (!current.livemode) unit.put({ ...keys.testMail(scope, kind, data.id), ...link }, { when: when.itemAbsent });
  unit.put({ ...daily, ...link }, { when: when.itemAbsent });
  unit.put({ ...quota, tenant, count: count + 1 }, { when: count ? when.eq('count', count) : when.itemAbsent });
  return commit(unit, storage, access, data, request, 'communication.prepared');
}

function allows(status: Message['status'], next: Report['status']) {
  if (status === 'prepared' || status === 'captured') return ['sent', 'cancelled', 'failed'].includes(next);
  if (status === 'sent') return ['delivered', 'bounced', 'failed', 'complaint'].includes(next);
  return status === 'delivered' && next === 'complaint';
}

export async function observe(storage: Storage, access: CompanyAccess, id: string, message: string, input: Report, now: Date) {
  const { scope, actor } = access;
  const request = digestOf(['observe', author(access), id, message, input]);
  const { data: current, token } = await readMessage(storage, scope, id, message);
  checkKind(access, current.kind);
  const prior = await again(storage, access, id, request);
  if (prior) return prior;
  const { observed_on, status, evidence_sha256 } = input;
  if (input.version !== current.version || !allows(current.status, status) ||
      observed_on < (current.observations.at(-1)?.observed_on ?? current.day) || observed_on > todayInRome(now)) throw changed();
  const version = current.version + 1;
  const entry = { actor: author(access), observed_on, status, evidence_sha256, created: now.toISOString(), version };
  const data = { ...current, version, status, observations: [...current.observations, entry] };
  const unit = storage.repository.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  await memberGuard(storage, access, unit);
  const tenant = stampOf(scope);
  unit.put({ ...keys.entity(scope, 'MAIL', message), tenant, ...data, review_token: token }, { when: when.eq('version', input.version) });
  if (status === 'bounced' || status === 'complaint') {
    // All copies of the address in this mode are suppressed. Do not retain the address outside the message.
    const key = keys.communicationBlock(scope, current.content.recipient);
    if (!await storage.repository.read(scope, key)) {
      unit.put({ ...key, tenant, message }, { when: when.itemAbsent });
    }
  }
  return commit(unit, storage, access, data, request, 'communication.observed');
}

async function commit(unit: UnitOfWork, storage: Storage, access: CompanyAccess, data: Message, request: string,
    type: 'communication.prepared' | 'communication.observed') {
  const { scope } = access;
  unit.put({ ...keys.communicationRetry(scope, request), tenant: stampOf(scope), message: data.id }, { when: when.itemAbsent });
  const object = { id: data.id, invoice: data.invoice, version: data.version };
  try {
    await unit.commit({ event: { type, object }, audit: { action: type, target: data.id, details: object } });
    return { created: true, data };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const retry = await again(storage, access, data.invoice, request);
    if (retry) return retry;
    throw changed();
  }
}
