import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { changed, inspect, linked, subjects, type Report } from '../src/features/access/access-review-model';
import type { Me, Membership } from '../src/features/access/rights';

const company: Membership = { role: 'admin', account: 'a', id: 'one', display_name: 'Alpha', live_status: 'inactive', sandbox_only: false };
const me: Me = { credential: { type: 'session' }, user: { subject: 'admin' }, locale: 'it',
  memberships: { companies: [company], accounts: [] }, object: 'me' };
const actor = (id: string, type: 'user' | 'api_key' = 'user') => ({ type, id });
async function fixture() {
  const snapshot = {
    object: 'access_report', account: company.account, company: company.id, reviewed_by: 'admin', as_of: '2026-12-01T10:00:00.000Z',
    coverage: { account_keys: 'not_authorized', modes: ['test', 'live'] },
    people: [{ subject: 'admin', account_role: null, company_status: 'active', company_role: 'admin' }],
    installations: [{ id: 'app', mode: 'test', created_by: 'removed' }],
    keys: [
      { id: 'manager', owner: 'company', mode: null, kind: 'management', created_by: actor('removed') },
      { id: 'child', owner: 'company', mode: 'test', kind: 'operational', created_by: actor('manager', 'api_key'), parent_key: 'manager' },
      { id: 'integration', owner: 'company', mode: 'test', kind: 'operational', created_by: actor('another'), installation: 'app' },
      { id: 'unrelated', owner: 'company', mode: 'live', kind: 'operational', created_by: actor('manager') },
    ],
    invitations: [{ id: 'pending', grantor: actor('manager', 'api_key') }],
    webhooks: [{ id: 'event', mode: 'test', owner: actor('child', 'api_key') }, { id: 'other', mode: 'test', owner: actor('child') }],
  };
  return { ...snapshot, sha256: await checksum(snapshot) } as Report;
}

it('follows delegation across an absent creator, app and management key while keeping user and key IDs distinct', async () => {
  const report = await fixture();
  expect(subjects(report)).toEqual(['admin', 'another', 'child', 'manager', 'removed']);
  const rows = linked(report, 'removed');
  expect(rows.people).toEqual([]);
  expect(rows.keys.map(key => key.id)).toEqual(['manager', 'child', 'integration']);
  expect(rows.webhooks.map(hook => hook.id)).toEqual(['event']);
  expect(rows.installations).toHaveLength(1);
  expect(rows.invitations).toHaveLength(1);
  expect(linked(report, 'manager').keys.map(key => key.id)).toEqual(['unrelated']);
  expect(linked(report, 'manager').invitations).toEqual([]);
  expect(linked(report, '')).toEqual(report);
});

it('checks current authority, coverage and exact contents before displaying or saving', async () => {
  const report = await fixture();
  await inspect(report, company, me);
  await expect(inspect(report, { ...company, role: 'viewer' }, me)).rejects.toThrow();
  await expect(inspect(report, company, { ...me, user: { subject: 'other' } })).rejects.toThrow();
  await expect(inspect({ ...report, invitations: [] }, company, me)).rejects.toThrow();
  for (const edit of [
    (item: Report) => { item.coverage.modes = ['test']; },
    (item: Report) => { item.company = 'wrong'; },
    (item: Report) => { item.coverage.account_keys = 'included'; },
    (item: Report) => { item.keys[2]!.owner = 'account'; },
    (item: Report) => { item.people[0]!.company_status = 'expired'; },
  ]) {
    const next = structuredClone(report);
    edit(next);
    const { sha256: previous, ...body } = next;
    next.sha256 = await checksum(body);
    expect(next.sha256).not.toBe(previous);
    await expect(inspect(next, company, me)).rejects.toThrow();
  }
});

it('allows a later identical reading but requires fresh review after a revocation', async () => {
  const report = await fixture();
  const reread = { ...report, sha256: 'changed', as_of: '2026-12-01T10:00:05.000Z' };
  expect(changed(report, reread)).toBe(false);
  expect(changed(report, { ...reread, keys: reread.keys.slice(1) })).toBe(true);
});
