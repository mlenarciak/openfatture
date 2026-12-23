import { isCivilDate } from '@openfatture/domain/civil-date';
import { statementAccount, verifyImport } from '@openfatture/domain/statement-file';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';

export type Movement = components['schemas']['StatementMovement'];
export type MovementList = components['schemas']['StatementMovementList'];
export type Direction = Movement['direction'];
export type MovementFilters = { account?: string; period?: string; direction?: Direction; state?: Movement['state'] };
export const changed = () => new LocalizedError('bank.changed');

export async function inspectMovement(row: Movement, company: string, livemode: boolean) {
  const { account, direction, date, amount, reference_sha256, evidence_sha256, currency } = row;
  if (!statementAccount.test(account) || !isCivilDate(date) || !/^[0-9a-f]{64}$/.test(reference_sha256) ||
      !['credit', 'debit'].includes(direction) || currency !== 'EUR' || !row.actor?.id || !Number.isFinite(Date.parse(row.created))) throw changed();
  await verifyImport(row, { account, direction, date, amount, reference_sha256, evidence_sha256, currency },
    { account, company, livemode }, false);
}
export function paging(page: { has_more: boolean; next_cursor: string | null }, cursor?: string) {
  if (page.has_more !== !!page.next_cursor || (cursor && page.next_cursor === cursor)) throw changed();
}
export async function inspectList(result: MovementList, company: string, live: boolean, query: MovementFilters, cursor?: string) {
  paging(result, cursor);
  const ids = new Set<string>();
  for (const row of result.data) {
    if (ids.has(row.id) || (query.account && row.account !== query.account) || (query.period && !row.date.startsWith(query.period)) ||
        (query.direction && row.direction !== query.direction) || (query.state && row.state !== query.state)) throw changed();
    await inspectMovement(row, company, live);
    ids.add(row.id);
  }
  return result;
}
