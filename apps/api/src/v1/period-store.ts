import type { ArtifactStore } from '../artifacts.js';
import { keys, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged, notFound } from './collections-balance.js';
import { ulid } from './context.js';
import { evidence, publish } from './period-evidence.js';
import { sha256 } from './invoice-files.js';
import { positions, summarize } from './period-cash.js';
import { purchaseEntries } from './period-purchases.js';
import { salesEntries } from './period-sales.js';
import { report, snapshot, type Exception } from './period-schema.js';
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

export async function downloadPeriod(ports: PeriodPorts, scope: TenantScope, id: string) {
  const item = await retrieve(ports, scope, id);
  return { ...item, report: await evidence(ports, item, report) };
}

export async function makePeriod(ports: PeriodPorts, access: CompanyAccess, period: string) {
  const { scope } = access;
  const { storage, artifacts, now } = ports;
  if (!artifacts.putEvidence || !artifacts.readEvidence) throw damaged();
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
  return publish(ports, access, record, bytes, retrieve, { exceptions: exceptions.length });
}
