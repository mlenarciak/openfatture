import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { rightsFor } from '../src/features/access/rights';
import { inspectList, inspectMovement, type Movement } from '../src/features/invoices/statement-model';

const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const header = {
  object: 'statement_movement' as const, id: 'stm_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company, livemode: false, account: 'main',
  amount: '10.05', currency: 'EUR' as const, date: '2026-12-01', direction: 'debit' as const, version: 1, matched: '5.00', remaining: '5.05',
  previous_sha256: 'a'.repeat(64), reference_sha256: 'c'.repeat(64), evidence_sha256: 'e'.repeat(64),
  actor: { type: 'user' as const, id: 'owner' }, created: '2026-12-01T10:00:00.000Z', state: 'partial' as const,
};
async function movement(changes: Partial<Omit<Movement, 'review_sha256'>> = {}): Promise<Movement> {
  const item = { ...header, ...changes };
  return { ...item, review_sha256: await checksum(item) };
}
it('requires explicit statement grants for employees, separate posting permission for matches and both document reads', () => {
  for (const role of ['owner', 'admin'] as const) {
    expect(rightsFor({ role })).toMatchObject({ statements: true, importStatements: true, matchStatements: true });
  }
  expect(rightsFor({ role: 'accountant' })).toMatchObject({ statements: true, importStatements: false, matchStatements: false });
  for (const role of ['approver', 'member', 'viewer'] as const) expect(rightsFor({ role }).statements).toBe(false);
  const scopes = ['statements:write', 'collections:write', 'invoices:read', 'received_invoices:read'] as const;
  expect(rightsFor({ role: 'member', scopes: [...scopes] }).matchStatements).toBe(true);
  for (const missing of scopes) expect(rightsFor({ role: 'member', scopes: scopes.filter(s => s !== missing) }).statements).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['statements:write', 'collections:read', 'invoices:issue', 'received_invoices:read'] }))
    .toMatchObject({ statements: true, importStatements: true, matchStatements: false });
});
it('verifies evidence scope, status, amounts and review digest before presenting a statement', async () => {
  const row = await movement();
  await inspectMovement(row, company, false);
  for (const bad of [await movement({ account: 'invalid account' }), await movement({ remaining: '4.99' }),
    await movement({ state: 'excluded' }), await movement({ date: '2026-13-01' }), await movement({ livemode: true }),
    await movement({ company: 'cmp_else' }), { ...row, actor: { ...row.actor, id: 'other' } }]) {
    await expect(inspectMovement(bad, company, false)).rejects.toThrow();
  }
});
it('checks filters and prevents a repeated document or cursor from being displayed', async () => {
  const item = await movement();
  const page = { object: 'list' as const, data: [item], has_more: true, next_cursor: 'next' };
  await inspectList(page, company, false, { period: '2026-12', account: 'main', state: 'partial', direction: 'debit' });
  await expect(inspectList({ ...page, data: [item, item] }, company, false, {})).rejects.toThrow();
  await expect(inspectList(page, company, false, {}, 'next')).rejects.toThrow();
  for (const filter of [{ account: 'operating' }, { state: 'matched' }, { direction: 'credit' }, { period: '2026-11' }] as const) {
    await expect(inspectList(page, company, false, filter)).rejects.toThrow();
  }
});
