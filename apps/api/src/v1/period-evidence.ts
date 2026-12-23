import { when } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import type { Report, Snapshot } from './period-schema.js';
import { changed } from './period-sources.js';
import type { PeriodPorts } from './period-store.js';
import type { StatementReport, StatementSnapshot } from './statement-export-schema.js';

type Header = Snapshot | StatementSnapshot;
const address = ({ company, livemode, sha256 }: Header) => ({ company, livemode, sha256 });

export async function evidence<T extends Report | StatementReport>({ artifacts }: PeriodPorts, item: Header,
  schema: { parse(value: unknown): T }) {
  if (!artifacts.readEvidence) throw damaged();
  let bytes;
  try { bytes = await artifacts.readEvidence(address(item)); }
  catch { throw damaged(); }
  if (!bytes || bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw new ProblemError('evidence_unavailable');
  const data = schema.parse(JSON.parse(bytes.toString('utf8')));
  if (data.company !== item.company || data.livemode !== item.livemode || data.period !== item.period ||
      data.through !== item.through || canonical(data.totals) !== canonical(item.totals) ||
      sha256(canonical(data)) !== item.sha256) throw damaged();
  return data;
}

export async function publish<T extends Header>(ports: PeriodPorts, access: CompanyAccess, record: T, bytes: Buffer,
  retrieve: (ports: PeriodPorts, scope: TenantScope, id: string) => Promise<T>, details: Record<string, string | number>) {
  const { storage, artifacts } = ports;
  const { scope } = access;
  const { period, id, sha256: digest } = record;
  if (!artifacts.putEvidence || !artifacts.readEvidence) throw damaged();
  const repo = storage.repository;
  const statement = record.object === 'statement_export';
  const key = statement ? keys.statementExport(scope, id) : keys.periodExport(scope, id);
  const claim = statement ? keys.statementExportClaim(scope, digest) : keys.periodClaim(scope, digest);
  // Only publish after the private, content-addressed working copy exists. Identical retries can restore an expired copy.
  try { await artifacts.putEvidence(address(record), bytes); }
  catch { throw damaged(); }
  const recover = async () => {
    const saved = await repo.read(scope, claim);
    if (!saved) return;
    if (typeof saved.id !== 'string') throw damaged();
    const previous = await retrieve(ports, scope, saved.id);
    if (canonical({ ...previous, id, created: record.created }) !== canonical(record)) throw damaged();
    return { data: previous, created: false };
  };
  const prior = await recover();
  if (prior) return prior;
  const tenant = stampOf(scope);
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.put({ ...key, tenant, record }, { when: when.itemAbsent });
  unit.put({ ...claim, tenant, id }, { when: when.itemAbsent });
  try {
    await unit.commit({
      event: { type: statement ? 'statement_export.created' : 'period_export.created', object: { id } },
      audit: { action: statement ? 'statement_export.create' : 'period_export.create', target: id,
        details: { period, sha256: digest, ...details } },
    });
    return { data: record, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const duplicate = await recover();
    if (duplicate) return duplicate;
    throw changed();
  }
}
