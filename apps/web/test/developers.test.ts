import { describe, expect, it } from 'vitest';
import { defaults, firstSaleSettings, needsConfirmation, prepare, restrictAgent, type Settings, type Target } from '../src/features/developers/policy';
import { sample } from '../src/features/developers/samples';

const now = Date.parse('2026-03-26T14:00:00Z');
const company: Target = { company: 'cmp_1', owner: 'company', id: 'cmp_1', name: 'Test', sandbox: false, management: true };
const account: Target = { ...company, owner: 'account', id: 'acct_1', management: false };
const sandbox: Target = { ...company, sandbox: true };
const issue = (settings: Partial<Settings>, target = company) => prepare({ ...defaults, name: ' CRM ', ...settings }, target, now);

describe('credential review', () => {
  it('only prefills the first sale for a company sandbox with a short, limited test key', () => {
    const settings = firstSaleSettings(sandbox, 'Sales');
    expect(issue(settings, sandbox)).toEqual({ name: 'Sales', kind: 'operational', mode: 'test', agent: false,
      expires_at: '2026-04-25T14:00:00.000Z', scopes: ['company:read', 'invoices:write', 'invoices:issue', 'invoices:send'] });
    expect(firstSaleSettings(company, 'Other')).toEqual(defaults);
    expect(firstSaleSettings({ ...account, sandbox: true }, 'Other')).toEqual(defaults);
    expect(firstSaleSettings({ ...sandbox, installation: {} as Target['installation'] }, 'Other')).toEqual(defaults);
    expect(defaults.permissions).toEqual(['invoices:read']);
  });

  it('starts with just test invoice read and a fixed 90-day lifetime, ignoring any hidden fields', () => {
    const expected = { name: 'CRM', kind: 'operational', scopes: ['invoices:read'], mode: 'test', agent: false, expires_at: '2026-06-24T14:00:00.000Z' };
    expect(issue({ actions: ['keys:create'], companies: ['companies:write'], ceiling: ['customers:write'], modes: ['live'] })).toEqual(expected);
    expect(issue({ permissions: [] })).toBe('scopeError');
    expect(issue({ mode: 'live' }, sandbox)).toBe('modeError');
    expect(issue({ name: ' ' })).toBe('nameError');
    expect(issue({ name: 'of_test_' + 'X'.repeat(20) })).toBe('nameError');
  });
  it('accepts a future instant or explicit null and rejects a bad date or a past instant', () => {
    expect(issue({ expiry: 'never' })).toMatchObject({ expires_at: null });
    expect(issue({ expiry: 'custom', custom: '2031-02-01T10:00:00+02:00' })).toMatchObject({ expires_at: '2031-02-01T08:00:00.000Z' });
    for (const custom of ['', 'invalid', '2025-02-01T10:00', '2026-03-26T14:00Z']) expect(issue({ expiry: 'custom', custom })).toBe('dateError');
  });
  it('requires an extra confirmation for live, management, non-expiring and account-wide credentials', () => {
    const normal = issue({});
    if (typeof normal === 'string') throw Error(normal);
    expect(needsConfirmation(company, normal)).toBe(false);
    expect(needsConfirmation(account, normal)).toBe(true);
    expect(needsConfirmation(company, { ...normal, mode: 'live' })).toBe(true);
    expect(needsConfirmation(company, { ...normal, expires_at: null })).toBe(true);
    expect(needsConfirmation(company, { name: 'Management', kind: 'management', scopes: ['members:read'], expires_at: normal.expires_at })).toBe(true);
  });
  it('restricts agents without widening access or retaining hidden grants', () => {
    const source: Settings = { ...defaults, name: 'CRM', companies: ['companies:read', 'companies:write'],
      permissions: ['company:write', 'customers:write', 'invoices:write', 'invoices:issue', 'invoices:send'] };
    expect(issue({ ...source, agent: true }, account)).toBe('scopeError');
    expect(issue(restrictAgent(source), account)).toMatchObject({ scopes: ['customers:write', 'invoices:write', 'companies:read'], agent: true });
    expect(issue({ permissions: [], companies: ['companies:read'] }, account)).toMatchObject({ scopes: ['companies:read'] });
    expect(issue({ permissions: [], companies: ['companies:read'] })).toBe('scopeError');
  });
  it('omits operational inputs for management and never infers a permission ceiling', () => {
    const management: Settings = { ...defaults, name: 'Provisioner', kind: 'management', actions: ['keys:read'], mode: 'live', agent: true };
    expect(issue(management, account)).toBe('scopeError');
    expect(issue(management, { ...company, management: false })).toBe('scopeError');
    expect(issue(management)).toEqual({ name: 'Provisioner', kind: 'management', scopes: ['keys:read'], expires_at: '2026-06-24T14:00:00.000Z' });
    for (const action of ['keys:create', 'keys:rotate', 'members:invite', 'members:write'] as const) {
      expect(issue({ ...management, actions: [action] })).toBe('ceilingError');
    }
    const delegated: Settings = { ...management, actions: ['keys:rotate'], ceiling: ['products:read'] };
    expect(issue(delegated)).toMatchObject({ grantable_scopes: ['products:read'], grantable_modes: ['test'] });
    expect(issue({ ...delegated, modes: [] })).toBe('modeError');
    expect(issue({ ...delegated, modes: ['test', 'live'] }, sandbox)).toBe('modeError');
    expect(issue({ ...delegated, actions: ['members:invite'] })).not.toHaveProperty('grantable_modes');
  });
});

describe('server-side examples', () => {
  it('supports a prefixed API and forces test for company data', () => {
    for (const language of ['curl', 'Node.js'] as const) {
      const url = 'https://api.example.invalid/pilot/';
      const who = sample(url, company.id, 'who', language)!;
      expect(who).toContain('/pilot/v1/me');
      expect(who).toContain('OPENFATTURE_API_KEY');
      expect(who).not.toContain('OpenFatture-Mode');
      const list = sample(url, company.id, 'list', language)!;
      expect(list).toContain('/pilot/v1/invoices?limit=1');
      expect(list).toContain('OpenFatture-Mode');
      expect(list).toContain('test');
      expect(list).toContain(company.id);
    }
  });
  it('suppresses examples for insecure, secret-bearing or invalid targets', () => {
    for (const url of ['invalid', 'http://example.org', 'https://example.org?a=b', 'https://user@example.org', "https://example.org/quote'"]) {
      expect(sample(url, company.id, 'who', 'curl')).toBeUndefined();
    }
    expect(sample('https://api.example.org', 'bad id', 'list', 'Node.js')).toBeUndefined();
  });
});

it('restricts historical data to ordinary company credentials with separate import consent', () => {
  const permissions: Settings['permissions'] = ['exports:read', 'invoice_imports:write'];
  expect(issue({ permissions })).toMatchObject({ scopes: permissions });
  expect(issue({ permissions: ['invoice_imports:write'] })).toBe('scopeError');
  expect(issue({ permissions, agent: true })).toBe('scopeError');
  expect(issue({ permissions }, account)).toBe('scopeError');
  expect(restrictAgent({ ...defaults, permissions }).permissions).toEqual([]);
});

it('binds child key mode, scope, company and expiry to the installation', () => {
  const grant = { object: 'app_installation', account: 'acct_1', company: company.id, livemode: false, id: 'ins_test',
    name: 'Planner', publisher: 'Example', reference: 'test', scopes: ['invoices:write', 'usage:read'], status: 'active',
    expires_at: '2026-03-29T14:00:00.000Z', created: '2026-03-26T14:00:00.000Z', created_by: 'owner',
    revoked_by: null, revoked_at: null, version: 1 } satisfies NonNullable<Target['installation']>;
  const target = { ...company, installation: grant };
  expect(issue({ expiry: 'grant' }, target)).toMatchObject({ installation: grant.id, scopes: ['invoices:read'], expires_at: grant.expires_at });
  expect(issue({ expiry: 'never' }, target)).toBe('dateError');
  expect(issue({}, target)).toBe('dateError');
  for (const patch of [{ agent: true }, { permissions: ['invoices:send'] }, { mode: 'live' }, { kind: 'management' }] satisfies Partial<Settings>[]) {
    expect(issue({ ...patch, expiry: 'grant' }, target)).toBe('scopeError');
  }
  expect(issue({ expiry: 'grant' }, { ...target, company: 'cmp_2' })).toBe('scopeError');
  expect(issue({ expiry: 'grant' }, { ...target, installation: { ...grant, status: 'revoked' } })).toBe('scopeError');
  expect(issue({ permissions: ['usage:read'] }, account)).toBe('scopeError');
});

it('keeps customer messages inside a company and removes hidden permissions when switching to an agent', () => {
  const permissions: Settings['permissions'] = ['invoices:read', 'communications:write'];
  expect(issue({ permissions }, company)).toMatchObject({ scopes: permissions });
  expect(issue({ permissions }, account)).toBe('scopeError');
  expect(issue({ permissions, agent: true }, company)).toBe('scopeError');
  expect(restrictAgent({ ...defaults, permissions }).permissions).toEqual(['invoices:read']);
});
