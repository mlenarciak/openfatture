import { when } from '@openfatture/storage';
import type { ArtifactStore } from '../artifacts.js';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged, notFound } from './collections-balance.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { positions, summarize } from './period-cash.js';
import { purchaseEntries } from './period-purchases.js';
import { salesEntries } from './period-sales.js';
import { report, snapshot, type Exception, type Snapshot } from './period-schema.js';
import { changed, collect, dates, limits, tooLarge } from './period-sources.js';

export interface PeriodPorts { storage: Storage; artifacts: ArtifactStore; now: () => Date }

export function header(scope: TenantScope, raw: { sk: string; record?: unknown }) {
  const value = snapshot.parse(raw.record);
  if (value.company !== scope.company || value.livemode !== (scope.mode === 'live') ||
      keys.periodExport(scope, value.id).sk !== raw.sk) throw damaged();
  return value;
}

async function retrieve({ storage }: PeriodPorts, scope: TenantScope, id: string) {
  const item = await storage.repository.read(scope, keys.periodExport(scope, id));
  if (!item) throw notFound();
  return header(scope, item);
}
const address = ({ company, livemode, sha256 }: Snapshot) => ({ company, livemode, sha256 });

export async function downloadPeriod(ports: PeriodPorts, scope: TenantScope, id: string) {
  const item = await retrieve(ports, scope, id);
  const { artifacts } = ports;
  if (!artifacts.readEvidence) throw damaged();
  let bytes;
  try { bytes = await artifacts.readEvidence(address(item)); }
  catch { throw damaged(); }
  if (!bytes || bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw new ProblemError('evidence_unavailable');
  const data = report.parse(JSON.parse(bytes.toString('utf8')));
  if (data.company !== item.company || data.livemode !== item.livemode || data.period !== item.period ||
      data.through !== item.through || canonical(data.totals) !== canonical(item.totals) ||
      sha256(canonical(data)) !== item.sha256) throw damaged();
  return { ...item, report: data };
}

export async function makePeriod(ports: PeriodPorts, access: CompanyAccess, period: string) {
  const { scope } = access;
  const { storage, artifacts, now } = ports;
  if (!artifacts.putEvidence || !artifacts.readEvidence) throw damaged();
  const repo = storage.repository;
  const range = dates(period, now());
  const { journal, history } = await collect(storage, scope);
  const exceptions: Exception[] = [];
  const sales = salesEntries(scope, journal, range, exceptions);
  const purchases = purchaseEntries(scope, journal, range, exceptions);
  const documents = [...sales.documents, ...purchases.documents];
  const { holds, payments, balances } = positions(scope, journal, range, documents, sales.review, exceptions);
  const totals = summarize(range, documents, payments, balances, exceptions);
  const shared = { company: scope.company, livemode: scope.mode === 'live', currency: 'EUR', period, through: range.through, totals };
  const data = report.parse({ object: 'period_report.v1', ...shared, basis: 'document_and_cash_dates_at_export',
    ...(purchases.classifications && { classifications: purchases.classifications }),
    documents, attempts: sales.attempts, received: purchases.received, payments, balances, holds, exceptions, history });
  const bytes = Buffer.from(canonical(data));
  if (bytes.length > limits.reportBytes) throw tooLarge();
  const digest = sha256(bytes);
  const stamp = now();
  if (range.through !== dates(period, stamp).through) throw changed();
  const id = 'pex_' + ulid(stamp.getTime());
  const record = snapshot.parse({ object: 'period_export', ...shared, id, created: stamp.toISOString(), bytes: bytes.length, sha256: digest });
  // Only publish after the private, content-addressed working copy exists. Identical retries can restore an expired copy.
  try { await artifacts.putEvidence(address(record), bytes); }
  catch { throw damaged(); }
  const claim = keys.periodClaim(scope, digest);
  const recover = async () => {
    const saved = await repo.read(scope, claim);
    if (!saved) return;
    if (typeof saved.id !== 'string') throw damaged();
    const previous = await retrieve(ports, scope, saved.id);
    if (previous.sha256 !== digest || previous.period !== period || previous.bytes !== bytes.length) throw damaged();
    return { data: previous, created: false };
  };
  const prior = await recover();
  if (prior) return prior;
  const tenant = stampOf(scope);
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.put({ ...keys.periodExport(scope, id), tenant, record }, { when: when.itemAbsent });
  unit.put({ ...claim, tenant, id }, { when: when.itemAbsent });
  try {
    await unit.commit({ event: { type: 'period_export.created', object: { id } },
      audit: { action: 'period_export.create', target: id, details: { period, sha256: digest, exceptions: exceptions.length } } });
    return { data: record, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const duplicate = await recover();
    if (duplicate) return duplicate;
    throw changed();
  }
}
