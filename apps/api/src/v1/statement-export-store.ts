import { keys, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged, notFound } from './collections-balance.js';
import { ulid } from './context.js';
import { sha256 } from './invoice-files.js';
import { evidence, publish } from './period-evidence.js';
import { changed, limits, tooLarge } from './period-sources.js';
import { downloadPeriod, type PeriodPorts } from './period-store.js';
import { collectStatements } from './statement-export-journal.js';
import { buildStatementReport } from './statement-export-report.js';
import { snapshot, statementReport, type StatementInput } from './statement-export-schema.js';

export function header(scope: TenantScope, raw: { sk: string; record?: unknown }) {
  const value = snapshot.parse(raw.record);
  if (value.company !== scope.company || value.livemode !== (scope.mode === 'live') ||
      keys.statementExport(scope, value.id).sk !== raw.sk) throw damaged();
  return value;
}

async function retrieve({ storage }: PeriodPorts, scope: TenantScope, id: string) {
  const item = await storage.repository.read(scope, keys.statementExport(scope, id));
  if (!item) throw notFound();
  return header(scope, item);
}

export async function downloadStatement(ports: PeriodPorts, scope: TenantScope, id: string) {
  const item = await retrieve(ports, scope, id);
  const report = await evidence(ports, item, statementReport);
  if (report.period_export !== item.period_export || report.period_sha256 !== item.period_sha256) throw damaged();
  return { ...item, report };
}

export async function makeStatement(ports: PeriodPorts, access: CompanyAccess, input: StatementInput) {
  const { scope } = access;
  const close = await downloadPeriod(ports, scope, input.period_export);
  if (close.sha256 !== input.period_sha256) throw changed();
  const journal = await collectStatements(ports.storage, scope);
  const report = buildStatementReport(scope, close, journal);
  const bytes = Buffer.from(canonical(report));
  if (bytes.length > limits.reportBytes) throw tooLarge();
  const stamp = ports.now();
  const { period, through, company, livemode, currency, totals } = report;
  const record = snapshot.parse({
    object: 'statement_export', id: 'stx_' + ulid(stamp.getTime()), created: stamp.toISOString(),
    ...input, bank_coverage_verified: false, period, through, company, livemode, currency, totals, bytes: bytes.length, sha256: sha256(bytes),
  });
  return publish(ports, access, record, bytes, retrieve, { period_export: input.period_export });
}
