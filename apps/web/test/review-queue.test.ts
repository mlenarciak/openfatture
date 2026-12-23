import { expect, it } from 'vitest';
import { currentWorkspace } from '../src/features/access/live-grant';
import { checkPage, surface, totals, type Observation } from '../src/features/access/review-queue-model';
import type { Membership } from '../src/features/access/rights';

const company: Membership = { role: 'accountant', id: 'a', display_name: 'Example', account: 'b', live_status: 'active', sandbox_only: false };
const shared = { company: 'a', livemode: true, observed_at: '2026-12-01T10:00:00Z', has_more: false, next_cursor: null };
const sales = { ...shared, object: 'transmission_exception_summary', page: {
  invoices_examined: 5, open: 1, acknowledged: 2, rejected: 2, provider_refused: 0, unknown_outcome: 1,
  submission_overdue: 0, outcome_overdue: 0, evidence_conflict: 0,
} } satisfies Observation;
const purchase = { ...shared, object: 'purchase_inbox_summary', page: {
  files_examined: 2, missing_metadata: 1, incomplete_files: 0, pending: 1, held: 3, approved: 5, excluded: 1, unclassified: 2, reopened: 1,
} } satisfies Observation;

it('routes by the selected environment, unexpired membership and separate read permissions', () => {
  expect(surface(company, true, 'user')).toMatchObject({ purchases: true, sales: true });
  expect(surface(company, true)).toBeUndefined();
  expect(surface(company, false, 'user')).toBeUndefined();
  expect(surface({ ...company, access_expires_at: '2000-01-01T00:00:00Z' }, true, 'user')).toBeUndefined();
  expect(surface({ ...company, sandbox_only: true }, true, 'user')).toBeUndefined();
  const firm = { ...company, role: 'member' as const, live_status: 'inactive' as const, sandbox_only: true };
  expect(surface({ ...firm, scopes: ['customers:read'] }, false, 'user')).toBeUndefined();
  const incoming = surface({ ...firm, scopes: ['received_invoices:read'] }, false, 'user');
  const outgoing = surface({ ...firm, scopes: ['invoices:read'] }, false, 'user');
  expect(incoming).toMatchObject({ purchases: true, sales: false });
  expect(outgoing).toMatchObject({ purchases: false, sales: true });
  expect(incoming?.fingerprint).not.toBe(outgoing?.fingerprint);
  expect(surface(firm, false, 'user')?.fingerprint).not.toBe(surface(firm, false, 'another')?.fingerprint);
});

it('binds an owner summary to the actual live business and the subject', () => {
  const owner = { ...company, role: 'owner' as const };
  const grant = { object: 'live_workspace' as const, livemode: true as const, company: 'a', account: 'b', subject: 'user',
    role: 'owner' as const, scopes: null, access_expires_at: null, profile_version: 1, revision: '7'.repeat(64) };
  expect(currentWorkspace(owner, 'user', grant)).toBe(true);
  for (const change of [{ livemode: false }, { company: 'other' }, { role: 'admin' }, { profile_version: null }, { account: 'other' }, { subject: 'other' }]) {
    expect(currentWorkspace(owner, 'user', { ...grant, ...change } as typeof grant)).toBe(false);
  }
  expect(currentWorkspace({ ...owner, sandbox_only: true }, 'user', grant)).toBe(false);
});

it('ignores double-counting between cause and ownership, and between supplier reviews and files', () => {
  const verified = (row: Observation) => checkPage(row, row.object, 'a', true, []);
  expect(totals([verified(sales), verified(sales)])).toMatchObject({ checked: 10, open: 2, assigned: 4 });
  expect(totals([verified(purchase)])).toMatchObject({ checked: 2, pending: 1, held: 3, categories: 3, missing: 1 });
  for (const change of [{ rejected: 0 }, { open: 0 }, { acknowledged: 1.5 }, { invoices_examined: 2 }, { rejected: -1 }]) {
    expect(() => verified({ ...sales, page: { ...sales.page, ...change } })).toThrow();
  }
  expect(() => totals([verified(sales), verified(purchase)])).toThrow();
  expect(() => totals([sales, { ...sales, company: 'other' }])).toThrow();
});

it('rejects mixed or repeated pages instead of displaying a false zero', () => {
  const inspect = (item: Observation) => checkPage(item, purchase.object, 'a', true, ['seen']);
  for (const change of [{ company: 'b' }, { livemode: false }, { observed_at: '??' }, { has_more: true }, { next_cursor: '' },
    { has_more: true, next_cursor: 'seen' }, { page: { ...purchase.page, reopened: 5 } }]) expect(() => inspect({ ...purchase, ...change })).toThrow();
  expect(() => inspect(sales)).toThrow();
});
