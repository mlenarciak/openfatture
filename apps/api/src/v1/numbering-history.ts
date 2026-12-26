import { when } from '@openfatture/storage';
import { keys, UnitOfWorkConflict, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { ProblemError } from './errors/problem.js';
import { checksum } from './numbering-report.js';

/** Same identity as history-analysis for the domestic supplier. Prevent an import racing numbering
 * or queue creation from slipping between a check and its write. A prior claim never issues an invoice. */
export function importedNumber(scope: TenantScope, vat: string, year: number, number: string) {
  return keys.historyClaim(scope, 'document', checksum(['outbound', 'IT', vat, String(year), number.trim().normalize('NFC')]));
}

export function fenceNumber(unit: UnitOfWork, scope: TenantScope, vat: string, year: number, number: string) {
  unit.check(importedNumber(scope, vat, year, number), when.itemAbsent, 'imported');
}

export function historyConflict(error: unknown): never {
  if (error instanceof UnitOfWorkConflict && error.labels.includes('history')) throw new ProblemError('historical_credit_changed');
  if (error instanceof UnitOfWorkConflict && error.labels.includes('imported')) throw new ProblemError('numbering_history_conflict');
  throw error;
}
