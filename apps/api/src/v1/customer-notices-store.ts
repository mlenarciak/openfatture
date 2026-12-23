import { isCivilDate, todayInRome } from '@openfatture/domain';
import { type Item, when } from '@openfatture/storage';
import {
  entityOf, invoiceRecordSchema, keys, stampOf, transmissionOf, UnitOfWorkConflict,
  type InvoiceRecord, type Repository, type StoredAttempt, type TenantScope,
} from '../repo/index.js';
import { archivePair } from './attempt-evidence.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged, notFound } from './collections-balance.js';
import { customerNotice, noticeInput, type Header, type Input, type Notice } from './customer-notices-schema.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';

export const stale = () => new ProblemError('concurrent_modification');
const hash = (value: unknown) => sha256(canonical(value));

function requestOf(row: Notice): Input {
  const { action, method, notified_on, reason, evidence_sha256, availability_explained, review_sha256, previous_sha256 } = row;
  return { action, method, notified_on, reason, evidence_sha256, availability_explained,
    review_sha256, previous_sha256, version: row.version - 1 };
}

function checked(scope: TenantScope, invoice: string, attempt: number, item: Item) {
  const parsed = customerNotice.safeParse(item);
  if (!parsed.success) throw damaged();
  const { record_sha256, ...rest } = parsed.data;
  if (rest.company !== scope.company || rest.livemode !== (scope.mode === 'live') || rest.invoice !== invoice ||
      rest.attempt !== attempt || item.sk !== keys.customerNotice(scope, invoice, attempt, rest.version).sk ||
      !noticeInput.safeParse(requestOf(parsed.data)).success || hash(rest) !== record_sha256 ||
      (rest.notified_on && (rest.notified_on < rest.available_at || rest.notified_on > todayInRome(new Date(rest.created))))) throw damaged();
  return parsed.data;
}

async function at(repo: Repository, scope: TenantScope, invoice: string, attempt: number, version: number) {
  const item = await repo.read(scope, keys.customerNotice(scope, invoice, attempt, version));
  if (item) return checked(scope, invoice, attempt, item);
}

/** Only an unambiguous MC belongs to this task. A later receipt or operator alarm always takes priority.
 * A contact made for an earlier revision cannot silently clear a new case. */
export async function inspectNotice(repo: Repository, scope: TenantScope, record: InvoiceRecord, stored: StoredAttempt): Promise<Header> {
  const { attempt: tx } = stored;
  const invoice = record.id;
  const attempt = tx.number;
  const livemode = scope.mode === 'live';
  if (record.livemode !== livemode || tx.invoice_id !== invoice) throw notFound();
  const head = await repo.read(scope, keys.customerNoticeHead(scope, invoice, attempt));
  if (!head && tx.state !== 'not_delivered') throw notFound();
  let latest: Notice | undefined;
  if (head) {
    if (typeof head.version !== 'number' || !Number.isSafeInteger(head.version) || head.version < 1 || head.version > 999_999_999_999) throw damaged();
    latest = await at(repo, scope, invoice, attempt, head.version);
    if (!latest || latest.record_sha256 !== head.record_sha256) throw damaged();
  }
  const eligible = record.status === 'not_delivered' && record.fiscal_issuance === 'issued' && record.sdi?.best_attempt === attempt &&
    !record.sdi.uncertain && !record.sdi.operator_alarm && tx.state === 'not_delivered' && !tx.operator_alarm && !tx.hash_mismatch &&
    tx.notifications.length === 1 && tx.notifications[0]?.type === 'MC' && !!tx.sdi_id && tx.sdi_id === record.sdi.sdi_id &&
    isCivilDate(tx.available_at) && tx.available_at === record.sdi.available_at && (!livemode || !!archivePair(tx));
  const reported = latest?.action === 'record' && latest.attempt_version === stored.version && latest.invoice_version === record.version &&
    latest.sdi_id === tx.sdi_id && latest.available_at === tx.available_at;
  const header: Omit<Header, 'review_sha256'> = {
    company: scope.company, livemode, invoice, attempt,
    invoice_version: record.version, attempt_version: stored.version, available_at: tx.available_at ?? null, sdi_id: tx.sdi_id ?? null,
    status: !eligible ? 'unavailable' : reported ? 'reported' : 'needed',
    version: latest?.version ?? 0, previous_sha256: latest?.record_sha256 ?? null,
  };
  return { ...header, review_sha256: eligible ? hash(header) : null };
}

export async function readNotice(repo: Repository, scope: TenantScope, invoice: string, attempt: number) {
  const [row, tx] = await Promise.all([repo.entity(scope, 'INV', invoice), repo.read(scope, keys.transmission(scope, invoice, attempt))]);
  if (!row || row.id !== invoice || !tx) throw notFound();
  const stored = transmissionOf(tx);
  if (stored.attempt.number !== attempt) throw notFound();
  const header = await inspectNotice(repo, scope, entityOf(invoiceRecordSchema, row), stored);
  if ((await repo.entity(scope, 'INV', invoice))?.version !== row.version) throw stale();
  return { header, tx: stored.attempt };
}

export async function verifiedNoticePage(repo: Repository, scope: TenantScope, header: Header, items: Item[], first: boolean, more: boolean) {
  const { invoice, attempt } = header;
  const rows = items.map(item => checked(scope, invoice, attempt, item));
  let next = rows.at(-1);
  if (!next) {
    if (!first || header.version || more) throw stale();
    return rows;
  }
  if (first && (rows[0]!.version !== header.version || rows[0]!.record_sha256 !== header.previous_sha256)) throw stale();
  if (more !== (next.version > 1)) throw damaged();
  if (more) {
    const earlier = await at(repo, scope, invoice, attempt, next.version - 1);
    if (!earlier || next.previous_sha256 !== earlier.record_sha256) throw damaged();
  }
  for (let i = rows.length - 2; i >= 0; i--) {
    const row = rows[i]!;
    if (row.version !== next.version + 1 || row.previous_sha256 !== next.record_sha256) throw damaged();
    next = row;
  }
  return rows;
}

export async function logNotice(repo: Repository, access: CompanyAccess, invoice: string, attempt: number, input: Input, now: Date) {
  const { actor, scope } = access;
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  const who = { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
  const version = input.version + 1;
  const replay = async () => {
    const saved = await at(repo, scope, invoice, attempt, version);
    if (!saved) return;
    if (canonical(saved.actor) !== canonical(who) || canonical(requestOf(saved)) !== canonical(input)) throw stale();
    return { data: saved, created: false };
  };
  const { header, tx } = await readNotice(repo, scope, invoice, attempt);
  const existing = await replay();
  if (existing) return existing;
  if (!header.sdi_id || !header.available_at || !header.review_sha256 ||
      input.review_sha256 !== header.review_sha256 || input.version !== header.version ||
      input.previous_sha256 !== header.previous_sha256 ||
      header.status !== (input.action === 'record' ? 'needed' : 'reported')) throw stale();
  if ((input.notified_on && (input.notified_on < header.available_at || input.notified_on > todayInRome(now))) ||
      (input.evidence_sha256 && (input.evidence_sha256 === tx.prepared?.sha256 ||
        tx.notifications.some(item => item.xml.sha256 === input.evidence_sha256)))) throw new ProblemError('validation_failed');
  const unsigned = {
    ...input, object: 'customer_notice', company: scope.company, livemode: header.livemode, invoice, attempt,
    invoice_version: header.invoice_version, attempt_version: header.attempt_version,
    available_at: header.available_at, sdi_id: header.sdi_id, actor: who, version, created: now.toISOString(),
  };
  const data = customerNotice.parse({ ...unsigned, record_sha256: hash(unsigned) });
  const unit = repo.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  const head = keys.customerNoticeHead(scope, invoice, attempt);
  unit.check(keys.entity(scope, 'INV', invoice), when.eq('version', header.invoice_version), 'invoice');
  unit.check(keys.transmission(scope, invoice, attempt), when.eq('version', header.attempt_version), 'attempt');
  unit.put({ ...keys.customerNotice(scope, invoice, attempt, version), tenant: stampOf(scope), ...data }, { when: when.itemAbsent, label: 'entry' });
  unit.put({ ...head, tenant: stampOf(scope), version, record_sha256: data.record_sha256 }, {
    when: input.previous_sha256 ? when.and(when.eq('version', input.version), when.eq('record_sha256', input.previous_sha256)) : when.itemAbsent,
    label: 'head',
  });
  try {
    await unit.commit({
      event: { type: input.action === 'record' ? 'customer_notice.recorded' : 'customer_notice.withdrawn', object: { id: invoice, attempt, version } },
      audit: { action: 'customer_notice.' + input.action, target: invoice, details: { attempt, version, record_sha256: data.record_sha256 } },
    });
    return { data, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const repeated = await replay();
    if (repeated) return repeated;
    throw stale();
  }
}
