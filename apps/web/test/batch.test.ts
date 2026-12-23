import { expect, it } from 'vitest';
import { authorized, propose, rowsFor, type Plan } from '../src/features/access/batch-model';
import type { Me, Membership } from '../src/features/access/rights';

const company: Membership = { role: 'owner', account: 'a', id: 'one', display_name: 'Alpha', live_status: 'inactive', sandbox_only: false };
const second: Membership = { ...company, account: 'b', role: 'admin', id: 'two', display_name: 'Beta', sandbox_only: true };
const client: Membership = { ...company, role: 'accountant', id: 'three' };
const me = { credential: { type: 'session' }, user: { subject: 'owner' }, locale: 'it',
  memberships: { companies: [company, second, client], accounts: [] }, object: 'me' } as Me;
const draft = { raw: '  Test@EXAMPLE.invalid \n b@example.invalid;', selected: [company, second],
  grant: { role: 'member' as const, scopes: ['customers:read' as const] }, mail: false, locale: 'it' as const };

it('freezes a normalized per-company review with independent skip reasons', () => {
  const input = structuredClone(draft);
  const plan = propose(me, input) as Plan;
  expect(plan.addresses).toEqual(['test@example.invalid', 'b@example.invalid']);
  input.selected[0]!.display_name = 'Later';
  input.grant.scopes.pop();
  expect(plan.selected[0]?.display_name).toBe('Alpha');
  expect(plan.grant.scopes).toEqual(['customers:read']);
  const rows = rowsFor(plan, new Map([
    ['one', { members: new Set(['test@example.invalid']), invitations: new Set<string>() }],
    ['two', { members: new Set<string>(), invitations: new Set(['b@example.invalid']) }],
  ]));
  expect(rows.map(row => [row.company, row.email, row.status])).toEqual([
    ['one', 'test@example.invalid', 'existing'], ['one', 'b@example.invalid', 'ready'],
    ['two', 'test@example.invalid', 'ready'], ['two', 'b@example.invalid', 'pending'],
  ]);
});

it('limits the number of grants across companies and rejects duplicates and unsupported privileges', () => {
  const many = Array.from({ length: 11 }, (_, i) => `person${i}@example.invalid`).join(',');
  expect(propose(me, { ...draft, raw: many })).toBe('many');
  expect(propose(me, { ...draft, raw: many, selected: [company] })).toBeTypeOf('object');
  expect(propose(me, { ...draft, raw: 'a@example.invalid;A@example.invalid' })).toBe('duplicate');
  expect(propose(me, { ...draft, raw: 'broken' })).toBe('email');
  expect(propose(me, draft, 'test@example.invalid')).toBe('self');
  expect(propose(me, { ...draft, grant: { role: 'member', scopes: [] } })).toBe('permissions');
  expect(propose(me, { ...draft, grant: { role: 'accountant', scopes: ['customers:read'] } })).toBe('permissions');
  expect(propose(me, { ...draft, grant: { role: 'admin' as never } })).toBe('permissions');
  for (const selected of [[], [client], [company, company]]) expect(propose(me, { ...draft, selected })).toBe('business');
});

it('rejects a changed session, company, privilege, business name, environment or activation', () => {
  const plan = propose(me, draft) as Plan;
  expect(authorized(me, plan)).toBe(true);
  expect(authorized(me, { ...plan, subject: 'other' })).toBe(false);
  for (const change of [{ role: 'admin' as const }, { id: 'two' }, { display_name: 'New' }, { account: 'b' },
    { live_status: 'active' as const }, { sandbox_only: true }]) {
    expect(authorized(me, { ...plan, selected: [{ ...company, ...change }] })).toBe(false);
  }
  expect(authorized({ ...me, memberships: null }, plan)).toBe(false);
  expect(authorized({ ...me, credential: { ...me.credential, type: 'api_key' } }, plan)).toBe(false);
});
