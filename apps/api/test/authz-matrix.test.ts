import { afterEach, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import { accountScope, membershipItems, tenantScope, COMPANY_ROLES, type AccountRole, type CompanyRole, type Mode } from '../src/repo/index.js';
import { ACTIONS, authorize, requireLiveActivated, type Action, type AuthzContext, type AuthzSubject } from '../src/v1/authz.js';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, NOW, pathF } from './support/companies.js';

// The authorization matrix of plan §5.2, written out here as the oracle, independently of src/v1/authz.ts. Every
// action is checked for every role, account role, mode, key kind, scope set and condition; the routes that exist are
// also driven over HTTP. A PR that adds a route for an action adds it to ROUTES (and a new action to ROWS).

/** ✓ (`y`), — (`n`), or a conditional cell of §5.2. */
type Mark = 'y' | 'n' | 'own' | 'no_approval' | 'not_own_4eyes' | 'non_privileged_target';
interface Row {
  /** owner, admin, member, approver, accountant, viewer; `account`: account roles only. */
  readonly roles: readonly Mark[] | 'account';
  /** The key scope that allows it; `never`: people only. */
  readonly key: string;
  /** Another scope that also allows it: a resource's write scope includes reading it (§5.2, amended in PR-28). */
  readonly alsoKey?: string;
  readonly thirdKey?: string;
  readonly accountKey?: true;
  readonly live?: true;
  readonly approval?: true;
}
const ROWS: Record<Action, Row> = {
  'invoices.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'invoices:read', alsoKey: 'invoices:write', thirdKey: 'invoices:issue' },
  'received_invoices.review': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'received_invoices:review' },
  'received_invoices.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'received_invoices:read' },
  'customers.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'customers:read', alsoKey: 'customers:write' },
  'company.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'company:read', alsoKey: 'company:write' },
  'customers.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'customers:write' },
  'products.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'products:read', alsoKey: 'products:write' },
  'products.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'products:write' },
  'drafts.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'invoices:write' },
  'drafts.delete': { roles: ['y', 'y', 'own', 'y', 'n', 'n'], key: 'invoices:write' },
  'invoices.finalize': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'invoices:issue' },
  'invoices.send': { roles: ['y', 'y', 'no_approval', 'not_own_4eyes', 'n', 'n'], key: 'invoices:send', approval: true },
  'invoices.notes': { roles: ['y', 'y', 'no_approval', 'y', 'n', 'n'], key: 'invoices:send', approval: true },
  'invoice_submissions.preview': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'invoice_submissions:read' },
  'transmissions.acknowledge': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'transmissions:write' },
  'delivery_notes.read': { roles: ['y', 'y', 'n', 'y', 'y', 'n'], key: 'delivery_notes:read', alsoKey: 'delivery_notes:write', thirdKey: 'delivery_notes:issue' },
  'delivery_notes.write': { roles: ['y', 'y', 'n', 'y', 'n', 'n'], key: 'delivery_notes:write' },
  'delivery_notes.issue': { roles: ['y', 'y', 'n', 'y', 'n', 'n'], key: 'delivery_notes:issue' },
  'self_invoices.read': { roles: ['y', 'y', 'n', 'y', 'y', 'n'], key: 'self_invoices:read', alsoKey: 'self_invoices:write' },
  'self_invoices.write': { roles: ['y', 'y', 'n', 'y', 'n', 'n'], key: 'self_invoices:write' },
  'recurring_invoices.read': { roles: ['y', 'y', 'n', 'y', 'y', 'n'], key: 'recurring_invoices:read', alsoKey: 'recurring_invoices:write' },
  'recurring_invoices.write': { roles: ['y', 'y', 'n', 'y', 'n', 'n'], key: 'recurring_invoices:write' },
  'quotes.read': { roles: ['y', 'y', 'y', 'y', 'y', 'n'], key: 'quotes:read', alsoKey: 'quotes:write', thirdKey: 'quotes:decide' },
  'quotes.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'quotes:write' },
  'quotes.decide': { roles: ['y', 'y', 'n', 'y', 'n', 'n'], key: 'quotes:decide' },
  'statements.read': { roles: ['y', 'y', 'n', 'n', 'y', 'n'], key: 'statements:read', alsoKey: 'statements:write' },
  'statements.write': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'statements:write' },
  'communications.read': { roles: ['y', 'y', 'y', 'y', 'y', 'n'], key: 'communications:read', alsoKey: 'communications:write' },
  'communications.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'communications:write' },
  'collections.read': { roles: ['y', 'y', 'y', 'y', 'y', 'n'], key: 'collections:read', alsoKey: 'collections:write' },
  'collections.write': { roles: ['y', 'y', 'y', 'y', 'n', 'n'], key: 'collections:write' },
  'invoice_imports.write': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'invoice_imports:write' },
  'receiving_route.history': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'receiving_route.observe': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'historical_credit.review': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'preservation.policy': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'preservation.observe': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'numbering.propose': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'numbering.approve': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'request_logs.read': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'installations.read': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'installations.manage': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'usage.read': { roles: ['y', 'y', 'n', 'n', 'y', 'n'], key: 'usage:read' },
  'exports.read': { roles: ['y', 'y', 'n', 'n', 'y', 'n'], key: 'exports:read' },
  'profile.live.write': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'company:write', live: true },
  'profile.test.write': { roles: ['y', 'y', 'y', 'n', 'n', 'n'], key: 'company:write' },
  'profile.test.reset': { roles: ['y', 'y', 'y', 'n', 'n', 'n'], key: 'company:write', live: true },
  'company.settings.write': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'company:write' },
  'members.manage': { roles: ['y', 'non_privileged_target', 'n', 'n', 'n', 'n'], key: 'never' },
  'api_keys.manage': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'never' },
  'events.read': { roles: ['y', 'y', 'y', 'y', 'y', 'y'], key: 'events:read' },
  'webhooks.read': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'webhooks:write', alsoKey: 'webhooks:replay' },
  'webhooks.replay': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'webhooks:replay' },
  'webhooks.manage': { roles: ['y', 'y', 'n', 'n', 'n', 'n'], key: 'webhooks:write' },
  'companies.read': { roles: 'account', key: 'companies:read', accountKey: true },
  'companies.create': { roles: 'account', key: 'companies:write', accountKey: true },
  'activation_links.create': { roles: 'account', key: 'companies:write', accountKey: true },
  'vat_verification.request': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'bindings.manage': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'live.activate': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
  'company.delete': { roles: ['y', 'n', 'n', 'n', 'n', 'n'], key: 'never' },
};

// Every combination of the facts, each also unknown (absent): conditional cells fail closed.
const CONTEXTS: AuthzContext[] = [];
for (const own of [undefined, true, false]) for (const approval_required of [undefined, true, false]) for (const target_role of [undefined, 'owner', 'admin', 'member'] as const) for (const new_role of [undefined, null, 'owner', 'admin', 'viewer'] as const) {
  CONTEXTS.push({ ...(own === undefined ? {} : { own }), ...(approval_required === undefined ? {} : { approval_required }), ...(target_role ? { target_role } : {}), ...(new_role !== undefined ? { new_role } : {}) });
}
function mark(value: Mark, context: AuthzContext): boolean {
  if (value === 'y' || value === 'n') return value === 'y';
  if (value === 'own') return context.own === true;
  if (value === 'no_approval') return context.approval_required === false;
  if (value === 'not_own_4eyes') return context.approval_required === false || (context.approval_required === true && context.own === false);
  return context.target_role !== undefined && context.target_role !== 'owner' && context.target_role !== 'admin'
      && context.new_role !== undefined && context.new_role !== 'owner' && context.new_role !== 'admin';
}
type Expected = 'allowed' | 'approval' | 'permission_denied' | 'live_credentials_required';
function expected(action: Action, subject: AuthzSubject, context: AuthzContext): Expected {
  const row = ROWS[action];
  if (subject.kind === 'person') {
    const allowed = row.roles === 'account' ? subject.account_role !== undefined
      : (subject.role !== undefined && mark(row.roles[COMPANY_ROLES.indexOf(subject.role)]!, context)) || (subject.account_role !== undefined && mark(row.roles[1]!, context));
    if (!allowed) return 'permission_denied';
  } else {
    if (['self_invoices.read', 'self_invoices.write', 'recurring_invoices.read', 'recurring_invoices.write', 'delivery_notes.read', 'delivery_notes.write', 'delivery_notes.issue', 'quotes.read', 'quotes.write', 'quotes.decide', 'statements.read', 'statements.write', 'communications.read', 'communications.write', 'collections.read', 'collections.write', 'exports.read', 'usage.read', 'invoice_imports.write', 'webhooks.read', 'webhooks.manage', 'webhooks.replay'].includes(action) &&
      (subject.owner === 'account' || subject.agent || !subject.scopes)) return 'permission_denied';
    if (row.key === 'never' || (row.accountKey && subject.owner !== 'account')) return 'permission_denied';
    if (subject.scopes !== null && !subject.scopes.includes(row.key) && !(row.alsoKey && subject.scopes.includes(row.alsoKey)) && !(row.thirdKey && subject.scopes.includes(row.thirdKey))) return 'permission_denied';
  }
  if (row.live && subject.mode !== 'live') return 'live_credentials_required';
  return subject.kind === 'key' && row.approval && subject.agent ? 'approval' : 'allowed';
}
const outcome = (action: Action, subject: AuthzSubject, context: AuthzContext): Expected => {
  const decision = authorize(subject, action, context);
  return decision.allowed ? (decision.approval ? 'approval' : 'allowed') : decision.code;
};

const MODES: Mode[] = ['test', 'live'];
const ACCOUNT_ROLES: Array<AccountRole | undefined> = [undefined, 'account_owner', 'account_admin'];
const people: AuthzSubject[] = [];
for (const mode of MODES) for (const account_role of ACCOUNT_ROLES) for (const role of [undefined, ...COMPANY_ROLES] as Array<CompanyRole | undefined>) {
  people.push({ kind: 'person', mode, ...(role ? { role } : {}), ...(account_role ? { account_role } : {}) });
}
const SCOPE_SETS: Array<readonly string[] | null> = [null, [], ['company:read'], ...[...new Set(Object.values(ROWS).map(row => row.key).filter(key => key.includes(':')))].map(key => [key])];
const keys: AuthzSubject[] = [];
for (const mode of MODES) for (const owner of ['company', 'account'] as const) for (const scopes of SCOPE_SETS) for (const agent of [false, true]) keys.push({ kind: 'key', mode, owner, scopes, agent });

describe('the §5.2 matrix (authz.ts)', () => {
  it('has a row for every action, and an action for every row', () => {
    expect([...ACTIONS].sort()).toEqual(Object.keys(ROWS).sort());
  });

  it.each(ACTIONS)('%s: every role, account role, mode and condition', action => {
    for (const subject of people) for (const context of CONTEXTS) expect(outcome(action, subject, context), JSON.stringify({ subject, context })).toBe(expected(action, subject, context));
  });

  it.each(ACTIONS)('%s: every key kind, scope set, mode and agent flag', action => {
    for (const subject of keys) expect(outcome(action, subject, {}), JSON.stringify(subject)).toBe(expected(action, subject, {}));
  });

  it('gives account roles admin on the account\'s companies, never the owner\'s own actions', () => {
    const accountAdmin: AuthzSubject = { kind: 'person', mode: 'live', account_role: 'account_admin', role: 'viewer' };
    expect(authorize(accountAdmin, 'profile.live.write')).toEqual({ allowed: true, administer: 'company' });
    for (const action of ['live.activate', 'bindings.manage', 'company.delete', 'vat_verification.request'] as const) expect(authorize(accountAdmin, action)).toEqual({ allowed: false, code: 'permission_denied' });
    expect(authorize(accountAdmin, 'members.manage', { target_role: 'owner' }).allowed).toBe(false);
    expect(authorize({ kind: 'person', mode: 'live', role: 'owner' }, 'companies.create').allowed).toBe(false);
  });

  it('gates finalize and send in live until the company is activated (403 live_mode_not_activated)', () => {
    expect(() => requireLiveActivated({ live_status: 'inactive' }, 'live')).toThrow(expect.objectContaining({ code: 'live_mode_not_activated' }));
    expect(() => requireLiveActivated({ live_status: 'pending_provider' }, 'live')).toThrow(expect.objectContaining({ code: 'live_mode_not_activated' }));
    expect(() => requireLiveActivated({ live_status: 'inactive' }, 'test')).not.toThrow();
    expect(() => requireLiveActivated({ live_status: 'active' }, 'live')).not.toThrow();
  });
});

// The routes of the actions above that exist so far. `mode` is the credential's; `ok` the success status. A by-ID route
// gets a fresh object (`seed`, created by the owner in that mode) for each call, so a DELETE never meets a 404.
const CUSTOMER = { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: createSyntheticIdentifiers(2828).partitaIva(), address: { street: 'Via degli Esempi', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } };
const PRODUCT = { name: 'Consulenza', unit_price: '60.00' };
const INVOICE = { customer: CUSTOMER, lines: [{ description: 'Consulenza', unit_price: '100.00' }] };
const SEEDS = { '/v1/customers': CUSTOMER, '/v1/products': PRODUCT, '/v1/invoices': INVOICE } as const;
type Context = { company: { id: string; account: string }; headers: (mode: Mode) => Record<string, string>; seed: (path: keyof typeof SEEDS, mode: Mode) => Promise<string>; finalized: (mode: Mode) => Promise<string> };
type Route = { mode: Mode; ok: number; request: (context: Context) => InjectOptions | Promise<InjectOptions> };
/** GET, PATCH and DELETE of one object of `path`, as routes of its read and write actions. */
const byId = (path: keyof typeof SEEDS, patch: object): { read: Route; write: Route[] } => ({
  read: { mode: 'test', ok: 200, request: async ({ headers, seed }) => ({ url: `${path}/${await seed(path, 'test')}`, headers: headers('test') }) },
  write: [
    { mode: 'live', ok: 200, request: async ({ headers, seed }) => ({ method: 'PATCH', url: `${path}/${await seed(path, 'live')}`, headers: headers('live'), payload: patch }) },
    { mode: 'test', ok: 200, request: async ({ headers, seed }) => ({ method: 'DELETE', url: `${path}/${await seed(path, 'test')}`, headers: headers('test') }) },
  ],
});
const customerById = byId('/v1/customers', { name: 'Rinominato S.r.l.' });
const productById = byId('/v1/products', { unit_price: '70.00' });
const invoiceById = byId('/v1/invoices', { notes: ['Grazie'] });
const ROUTES: Partial<Record<Action, Route | Route[]>> = {
  'company.read': { mode: 'test', ok: 200, request: ({ headers }) => ({ url: '/v1/company', headers: headers('test') }) },
  'company.settings.write': { mode: 'live', ok: 200, request: ({ headers }) => ({ method: 'PATCH', url: '/v1/company', headers: headers('live'), payload: { display_name: 'Rinominata' } }) },
  'profile.live.write': { mode: 'live', ok: 200, request: ({ headers }) => ({ method: 'PATCH', url: '/v1/company/profile?mode=live', headers: headers('live'), payload: { seat: { street_number: '3' } } }) },
  'profile.test.write': { mode: 'test', ok: 200, request: ({ headers }) => ({ method: 'PATCH', url: '/v1/company/profile', headers: headers('test'), payload: { seat: { street_number: '4' } } }) },
  'profile.test.reset': { mode: 'live', ok: 200, request: ({ headers }) => ({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: headers('live') }) },
  'companies.read': { mode: 'live', ok: 200, request: ({ company, headers }) => ({ url: `/v1/companies?account=${company.account}`, headers: headers('live') }) },
  'companies.create': { mode: 'live', ok: 201, request: ({ company, headers }) => ({ method: 'POST', url: '/v1/companies', headers: { ...headers('live'), 'idempotency-key': `k-${Math.random()}` }, payload: pathF({ account: company.account }) }) },
  // PR-28: customers and products, in both modes: the list and create routes, and GET, PATCH and DELETE by ID.
  'customers.read': [{ mode: 'live', ok: 200, request: ({ headers }) => ({ url: '/v1/customers', headers: headers('live') }) }, customerById.read],
  'customers.write': [{ mode: 'test', ok: 201, request: ({ headers }) => ({ method: 'POST', url: '/v1/customers', headers: headers('test'), payload: CUSTOMER }) }, ...customerById.write],
  'products.read': [{ mode: 'test', ok: 200, request: ({ headers }) => ({ url: '/v1/products', headers: headers('test') }) }, productById.read],
  'products.write': [{ mode: 'live', ok: 201, request: ({ headers }) => ({ method: 'POST', url: '/v1/products', headers: headers('live'), payload: PRODUCT }) }, ...productById.write],
  // PR-31: invoice drafts (the owner's, so a member's delete is not their own), preview and validate, in both modes.
  'invoices.read': [
    { mode: 'live', ok: 200, request: ({ headers }) => ({ url: '/v1/invoices', headers: headers('live') }) }, invoiceById.read,
    { mode: 'test', ok: 200, request: ({ headers }) => ({ method: 'POST', url: '/v1/invoices/preview', headers: headers('test'), payload: INVOICE }) },
    { mode: 'live', ok: 200, request: ({ headers }) => ({ method: 'POST', url: '/v1/invoices/validate', headers: headers('live'), payload: INVOICE }) },
    { mode: 'test', ok: 200, request: async ({ headers, finalized }) => ({ url: '/v1/invoices/' + await finalized('test') + '/pdf', headers: headers('test') }) },
    { mode: 'live', ok: 200, request: async ({ headers, seed }) => ({ url: '/v1/invoices/' + await seed('/v1/invoices', 'live') + '/proforma.pdf', headers: headers('live') }) },
    // PR-31b: the XML of a finalized invoice and the yearly summary.
    { mode: 'test', ok: 200, request: async ({ headers, finalized }) => ({ url: `/v1/invoices/${await finalized('test')}/xml`, headers: headers('test') }) },
    { mode: 'live', ok: 200, request: ({ headers }) => ({ url: '/v1/invoices/summary?year=2026', headers: headers('live') }) },
  ],
  // PR-31b: finalize a fresh draft; reopen and void a freshly finalized invoice (so it holds the highest number).
  'invoices.finalize': [
    { mode: 'test', ok: 200, request: async ({ headers, seed }) => ({ method: 'POST', url: `/v1/invoices/${await seed('/v1/invoices', 'test')}/finalize`, headers: headers('test') }) },
    { mode: 'test', ok: 200, request: async ({ headers, finalized }) => ({ method: 'POST', url: `/v1/invoices/${await finalized('test')}/reopen`, headers: headers('test') }) },
    { mode: 'test', ok: 200, request: async ({ headers, finalized }) => ({ method: 'POST', url: `/v1/invoices/${await finalized('test')}/void`, headers: headers('test') }) },
  ],
  'drafts.write': [{ mode: 'test', ok: 201, request: ({ headers }) => ({ method: 'POST', url: '/v1/invoices', headers: headers('test'), payload: INVOICE }) }, invoiceById.write[0]!],
  'drafts.delete': invoiceById.write[1]!,
};
const CASES = Object.entries(ROUTES).flatMap(([action, routes]) => [routes!].flat().map((route, index) => [`${action} #${index}`, action as Action, route] as const));

describe('the matrix over HTTP, for the routes that exist', () => {
  const apps: Array<ReturnType<typeof harness>> = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });

  // A fresh store per route and principal class keeps updates in one class out of the next.
  async function scenario(route: Route) {
    const h = harness(undefined, { worker: handle });
    apps.push(h);
    const company = await h.create('owner-0');
    const seed: Context['seed'] = async (path, mode) => {
      const created = await h.call({ method: 'POST', url: path, headers: h.as('owner-0', { 'openfatture-company': company.id, 'openfatture-mode': mode }), payload: SEEDS[path] });
      expect(created.statusCode, created.body).toBe(201);
      return created.json().id as string;
    };
    const finalized: Context['finalized'] = async mode => {
      const id = await seed('/v1/invoices', mode);
      const done = await h.call({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as('owner-0', { 'openfatture-company': company.id, 'openfatture-mode': mode }) });
      expect(done.statusCode, done.body).toBe(200);
      return id;
    };
    const statusOf = (outcome: Expected) => outcome === 'allowed' || outcome === 'approval' ? route.ok : 403;
    return { h, company, seed, finalized, statusOf };
  }

  it.each(CASES)('%s with people', async (_name, action, route) => {
    const { h, company, seed, finalized, statusOf } = await scenario(route);
    // People: one per company role, and an account admin without a company role. An account-level route does not find
    // an account its caller holds no role in (404, never 403).
    const persons: Array<{ sub: string; subject: AuthzSubject }> = COMPANY_ROLES.filter(role => role !== 'owner').map(role => ({ sub: `as-${role}`, subject: { kind: 'person', mode: route.mode, role } }));
    for (const { sub, subject } of persons) await h.join(company, sub, (subject as { role: CompanyRole }).role);
    persons.push({ sub: 'owner-0', subject: { kind: 'person', mode: route.mode, role: 'owner', account_role: 'account_owner' } });
    const admin = 'portfolio-admin';
    const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
    const unit = h.repository.unitOfWork(scope, { type: 'user', subject: 'owner-0' }, { administer: 'account' });
    for (const row of membershipItems(accountScope(company.account), admin, 'account_admin', NOW.toISOString())) unit.put(row);
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: company.id } },
      audit: { action: 'account.member.add', target: admin } });
    expect(await h.repository.companyMember(scope, admin)).toBeUndefined();
    persons.push({ sub: admin, subject: { kind: 'person', mode: route.mode, account_role: 'account_admin' } });
    for (const { sub, subject } of persons) {
      const response = await h.call(await route.request({ company, seed, finalized, headers: mode => h.as(sub, { 'openfatture-company': company.id, 'openfatture-mode': mode }) }));
      const want = expected(action, subject, {});
      const status = ROWS[action].roles === 'account' && want === 'permission_denied' ? 404 : statusOf(want);
      expect(`${sub}: ${response.statusCode}`, response.body).toBe(`${sub}: ${status}`);
      if (status === 403) expect(response.json().code).toBe(want);
    }
  });

  for (const owner of ['company', 'account'] as const) it.each(CASES)(`%s with ${owner} keys`, async (_name, action, route) => {
    const { h, company, seed, finalized, statusOf } = await scenario(route);
    // Keys of the route's mode: company and account keys, with the action's scope (or the write scope that includes
    // it), another scope, or unrestricted.
    // Invoice routes also try the read scope and the send scope alone (PR-31b: neither may finalize, reopen or void).
    const invoiceScopes = /^(invoices|drafts)\./.test(action) ? [['invoices:read'], ['invoices:send']] : [];
    for (const scopes of [null, [ROWS[action].key], ...(ROWS[action].alsoKey ? [[ROWS[action].alsoKey!]] : []), ...(ROWS[action].thirdKey ? [[ROWS[action].thirdKey!]] : []), ['exports:read'], ...invoiceScopes]) {
      const secret = h.key({ account: company.account, ...(owner === 'company' ? { company: company.id } : {}) }, route.mode, scopes);
      const response = await h.call(await route.request({ company, seed, finalized, headers: () => h.as(secret, owner === 'account' ? { 'openfatture-company': company.id } : {}) }));
      const want = expected(action, { kind: 'key', mode: route.mode, owner, scopes, agent: false }, {});
      expect(`${owner} ${JSON.stringify(scopes)}: ${response.statusCode}`, response.body).toBe(`${owner} ${JSON.stringify(scopes)}: ${statusOf(want)}`);
    }
  });
});
