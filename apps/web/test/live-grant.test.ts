import { expect, it } from 'vitest';
import { acceptsGrant, liveChoice, liveRights } from '../src/features/access/live-grant';
import type { Membership } from '../src/features/access/rights';
import type { components } from '../src/api/v1-schema';

const staff: Membership = { role: 'member', scopes: ['received_invoices:read'], live_status: 'active', id: 'one',
  account: 'a', display_name: 'Alpha', sandbox_only: false };
const grant: components['schemas']['LiveWorkspace'] = {
  object: 'live_workspace', livemode: true, company: 'one', account: 'a', role: 'member', subject: 'user',
  scopes: ['received_invoices:read'], access_expires_at: null, profile_version: null, revision: '4'.repeat(64),
};

it('binds production entry to the precise authenticated human, grant, status and company', () => {
  const identity = liveChoice(staff, 'user');
  expect(identity).toBeTruthy();
  expect(liveChoice(staff, 'another')).not.toBe(identity);
  for (const change of [{ id: 'two' }, { account: 'b' }, { scopes: ['invoices:read'] }, { access_expires_at: '2099-12-01T10:00:00Z' }]) {
    expect(liveChoice({ ...staff, ...change } as Membership, 'user')).not.toBe(identity);
  }
  for (const change of [{ sandbox_only: true }, { live_status: 'suspended' }, { role: 'owner' }, { scopes: ['invoices:send'] },
    { access_expires_at: '2000-01-01T00:00:00Z' }, { access_expires_at: 'invalid' }]) {
    expect(liveChoice({ ...staff, ...change } as Membership, 'user')).toBeUndefined();
  }
  expect(acceptsGrant(staff, 'user', grant)).toBe(true);
  for (const change of [{ company: 'two' }, { account: 'b' }, { subject: 'another' }, { role: 'admin' }, { scopes: null },
    { profile_version: 1 }, { access_expires_at: '2099-12-01T10:00:00Z' }, { revision: 'malformed' }, { livemode: false }]) {
    expect(acceptsGrant(staff, 'user', { ...grant, ...change } as typeof grant)).toBe(false);
  }
});

it('limits browser approval to a readable document and issuer, without granting edit rights', () => {
  expect(liveRights({ ...staff, scopes: undefined })).toMatchObject({ editProfile: false });
  expect(liveRights({ ...staff, role: 'admin', scopes: undefined })).toMatchObject({ editProfile: true });
  expect(liveRights(staff)).toMatchObject({ received: true, profile: false, invoices: false, reviewPurchases: false });
  expect(liveRights({ ...staff, scopes: ['invoices:write', 'invoices:issue', 'invoices:send'] })).toMatchObject({ draft: true, issue: false, send: false });
  expect(liveRights({ ...staff, scopes: ['company:read', 'invoices:issue'] })).toMatchObject({ draft: false, issue: true, send: false });
  expect(liveRights({ ...staff, scopes: ['company:read', 'invoices:read', 'invoices:send'] })).toMatchObject({ draft: false, issue: false, send: true });
  expect(liveRights({ ...staff, role: 'accountant', scopes: undefined })).toMatchObject({ history: true, collections: true, recordCash: false, draft: false, issue: false, send: false });
});
