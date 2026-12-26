import type { ManagementScope } from '@openfatture/domain/access';
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import {
  accountScope, ACCOUNT_ID, activeKey, API_KEY_ID, COMPANY_ID, keyPrefix, managementAllows, managementOf, tenantScope, type Grantor, type ManagementGrant,
  type AccountRole, type AccountScope, type Actor, type Company, type CompanyRole, type Mode, type Repository, type TenantScope,
} from '../repo/index.js';
import { bindSessionGrant } from '../repo/session-grant.js';
import { keyInUrl } from './key-url.js';
import { API_KEY_PREFIX, parseApiKey, type KeyPrefix, type ParsedApiKey } from './api-key-format.js';
import type { AuthzSubject } from './authz.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';

/**
 * Who a `/v1` request acts as. An API key belongs to its account and, for a company key, to one company (§2.2 "Auth");
 * stored credentials always have an explicit list of scopes. Test resolvers also model unrestricted legacy credentials.
 */
export type Principal =
  | { type: 'session'; subject: string; verifiedEmail?: string }
  | { type: 'api_key'; mode: KeyPrefix; keyId: string; account: string; company?: string; scopes: readonly string[] | null; agent: boolean;
      expiresAt?: string; installation?: string; management?: ManagementGrant; presentedDigest?: string };

/** Verifies a session access token of the current user pool; throws when it is invalid or expired. */
export type VerifySession = (token: string) => Promise<{ subject: string; verifiedEmail?: string }>;
/** Only called after the offline shape and checksum checks pass. */
export type ResolveApiKey = (key: ParsedApiKey) => Promise<Principal | undefined>;

/** Cache only misses for 60 seconds. Each success reads a current key and, where applicable, the
 * issuing management credential. A dangling lookup, expired overlap or changed owner confers no rights.
 */
export function storedApiKeys(repository: Repository, now: () => Date = () => new Date()): ResolveApiKey {
  const misses = new Map<string, number>();
  return async key => {
    const ms = now().getTime();
    const digest = createHash('sha256').update(key.secret, 'utf8').digest('hex');
    if ((misses.get(digest) ?? 0) > ms) return;
    const link = await repository.apiKeyLookup(digest);
    if (!link || link.prefix !== key.mode || !API_KEY_ID.test(link.key)) {
      if (misses.size >= 1000) misses.delete(misses.keys().next().value!);
      misses.set(digest, ms + 60_000);
      return;
    }
    const scope = link.company
      ? tenantScope({ company: link.company, account: link.account, mode: link.prefix === 'live' ? 'live' : 'test' })
      : accountScope(link.account);
    const record = await repository.credentials.get(scope, link.key);
    if (!record || keyPrefix(record) !== key.mode || !activeKey(record, ms)) return;
    if (record.digest !== digest && !(record.previous_digest === digest && record.previous_expires_at && Date.parse(record.previous_expires_at) > ms)) return;
    if (!await repository.credentials.parentActive(scope, record, ms)) return;
    await repository.credentials.recordUse(scope, record, ms);
    return { type: 'api_key', mode: key.mode, keyId: record.id, account: record.account, ...(record.company ? { company: record.company } : {}),
      scopes: record.scopes, agent: record.agent, ...(record.installation ? { installation: record.installation } : {}), ...(record.expires_at ? { expiresAt: record.expires_at } : {}),
      ...(record.kind === 'management' ? { management: managementOf(record), presentedDigest: digest } : {}) };
  };
}

type Credential = { kind: 'none' } | { kind: 'api_key'; value: string } | { kind: 'token'; value: string } | { kind: 'unsupported' };

/** Reads `Authorization`: `Bearer <token or key>`, or Basic with the key as username (`curl -u of_test_…:`). */
export function readCredential(header: string | undefined): Credential {
  if (!header?.trim()) return { kind: 'none' };
  const [scheme = '', value = ''] = header.trim().split(/\s+/, 2);
  if (scheme.toLowerCase() === 'bearer' && value) return value.startsWith(API_KEY_PREFIX) ? { kind: 'api_key', value } : { kind: 'token', value };
  if (scheme.toLowerCase() === 'basic' && value) {
    const username = Buffer.from(value, 'base64').toString('utf8').split(':')[0] ?? '';
    if (username.startsWith(API_KEY_PREFIX)) return { kind: 'api_key', value: username };
  }
  return { kind: 'unsupported' };
}

/**
 * The offline pre-check of every `/v1` request, public routes and unknown paths included (plan §2.2 "Auth", §5.3,
 * SEC-05): a key in the URL is refused, and an `of_` credential with a bad shape or checksum fails before any lookup
 * or storage read, so typos and garbage never cost a read.
 */
export function preCheck(request: FastifyRequest): void {
  if (keyInUrl(request.url)) throw new ProblemError('api_key_in_query');
  const credential = readCredential(request.headers.authorization);
  if (credential.kind === 'api_key' && !parseApiKey(credential.value)) throw new ProblemError('api_key_malformed');
}

/** A single-valued request header (Node joins a repeated one with commas, so it fails its format). */
const header = (request: FastifyRequest, name: string) => {
  const value = request.headers[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};
const HEADER_FORMAT = { 'OpenFatture-Mode': { en: '`test` or `live`.', it: '`test` oppure `live`.' }, 'OpenFatture-Company': { en: '`cmp_` and 26 characters.', it: '`cmp_` e 26 caratteri.' } };
const invalidHeader = (request: FastifyRequest, name: keyof typeof HEADER_FORMAT) =>
  new ProblemError('invalid_request', { errors: [{ parameter: name, code: 'invalid', detail: HEADER_FORMAT[name][request.locale ?? 'en'] }] });
/** `OpenFatture-Mode`, when sent. */
function modeHeader(request: FastifyRequest): Mode | undefined {
  const value = header(request, 'openfatture-mode');
  if (value !== undefined && value !== 'test' && value !== 'live') throw invalidHeader(request, 'OpenFatture-Mode');
  return value as Mode | undefined;
}
/** `OpenFatture-Company`, when sent. */
function companyHeader(request: FastifyRequest): string | undefined {
  const value = header(request, 'openfatture-company');
  if (value !== undefined && !COMPANY_ID.test(value)) throw invalidHeader(request, 'OpenFatture-Company');
  return value;
}

/**
 * The `/v1` authentication step of a non-public route; the `/v1` hook runs `preCheck` first. A key that also sends
 * `OpenFatture-Mode` must send its own mode (`400 mode_mismatch`), and a company key's `OpenFatture-Company` must name
 * its own company (`403 company_mismatch`), on every route (§2.2 "Company selection", "Mode").
 */
export async function authenticate(request: FastifyRequest, verifySession: VerifySession, resolveApiKey: ResolveApiKey): Promise<Principal> {
  const credential = readCredential(request.headers.authorization);
  if (credential.kind === 'none' || credential.kind === 'unsupported') throw new ProblemError('authentication_required');
  if (credential.kind === 'api_key') {
    const key = parseApiKey(credential.value);
    if (!key) throw new ProblemError('api_key_malformed');
    const principal = await resolveApiKey(key);
    if (!principal || principal.type !== 'api_key') throw new ProblemError('api_key_invalid');
    const mode = modeHeader(request), company = companyHeader(request);
    if (mode !== undefined && mode !== principal.mode) throw new ProblemError('mode_mismatch');
    if (company !== undefined && principal.company !== undefined && company !== principal.company) throw new ProblemError('company_mismatch');
    return principal;
  }
  try {
    const user = await verifySession(credential.value);
    return { type: 'session', subject: user.subject, ...(user.verifiedEmail ? { verifiedEmail: user.verifiedEmail } : {}) };
  }
  catch { throw new ProblemError('invalid_token'); }
}

// Scopes (§5.1). This module is the only one that builds them (eslint.config.js `scopeConstruction`): from an API key
// record, or from a membership verified for the session's `sub`, with the account always taken from the company's
// metadata, never from a membership or an account link (ADR-0006, PR-25).

const notFound = () => new ProblemError('resource_not_found');
const actorOf = (principal: Principal): Actor => principal.type === 'session' ? { type: 'user', subject: principal.subject } : { type: 'api_key', key: principal.keyId, agent: principal.agent,
  ...(principal.installation ? { installation: principal.installation } : {}) };
const keySubject = (principal: Extract<Principal, { type: 'api_key' }>): AuthzSubject =>
  ({ kind: 'key', mode: principal.mode === 'manage' ? 'test' : principal.mode, owner: principal.company ? 'company' : 'account',
    scopes: principal.mode === 'manage' ? [] : principal.scopes, agent: principal.agent });

/** Authenticated operational company key only. Trace scope always comes from the key, including on rejected requests. */
export function traceSubject(request: FastifyRequest) {
  const who = request.principal;
  if (who?.type !== 'api_key' || !who.company || who.mode === 'manage') return;
  return { scope: tenantScope({ account: who.account, company: who.company, mode: who.mode }), id: who.keyId };
}

/** A company-scoped request, resolved: the company, the scopes the credential may act in, and who acts. */
export interface CompanyAccess {
  readonly principal: Principal;
  readonly actor: Actor;
  readonly company: Company;
  /** The mode the credential acts in: the key's, or the session's `OpenFatture-Mode`. */
  readonly mode: Mode;
  /** The scope of `mode`. */
  readonly scope: TenantScope;
  /** The scopes the credential may address: a live credential also the test copy, a test credential never live. */
  readonly scopes: { readonly test: TenantScope; readonly live?: TenantScope };
  readonly subject: AuthzSubject;
}

/**
 * The company a request acts for (§2.2 "Company selection", §5.1). On company-scoped routes (`company` omitted) a
 * session must send `OpenFatture-Company` (`400 company_required`) and `OpenFatture-Mode` (`400 mode_required`, no
 * default); an account key sends the company header too; a company key acts for its own company. On the account-scoped
 * `/v1/companies/{id}` routes the path names the company, and a session acts in the mode it sends, else the company's
 * home mode (live, or test for a sandbox). A company the credential cannot see is not found (404, never 403), whatever the reason. Live mode on
 * a developer sandbox is `403 sandbox_only`, except for `shared` reads (the company metadata, shared by both modes),
 * which a live key makes on a sandbox of its account in test mode.
 */
export async function companyAccess(request: FastifyRequest, repository: Repository, options: { company?: string; shared?: boolean } = {}): Promise<CompanyAccess> {
  const principal = request.principal!;
  const path = options.company;
  let id: string | undefined, mode: Mode | undefined;
  if (principal.type === 'api_key') {
    id = path ?? principal.company ?? companyHeader(request);
    if (!id) throw new ProblemError('company_required');
    mode = principal.mode === 'manage' ? undefined : principal.mode;
  } else if (path === undefined) {
    id = companyHeader(request);
    if (!id) throw new ProblemError('company_required');
    mode = modeHeader(request);
    if (!mode) throw new ProblemError('mode_required');
  } else {
    id = path;
    // The path names the company; a session may still name the mode, else it acts in the company's home mode.
    mode = modeHeader(request);
  }
  const company = COMPANY_ID.test(id) ? await repository.companyRecord(id) : undefined;
  if (!company) throw notFound();
  if (principal.type === 'api_key' && (company.account !== principal.account || (principal.company !== undefined && principal.company !== company.id))) throw notFound();
  mode ??= company.sandbox_only ? 'test' : 'live';
  const test = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  let subject: AuthzSubject;
  const actor = actorOf(principal);
  if (principal.type === 'api_key') subject = keySubject(principal);
  else {
    // Account roles are admin on every company of the account (§5.2), and alone act at account level.
    const [member, accountRole] = await Promise.all([repository.companyMember(test, principal.subject), repository.accountRole(accountScope(company.account), principal.subject)]);
    if (!member && !accountRole) throw notFound();
    if (member && !accountRole) bindSessionGrant(actor, test, member);
    subject = { kind: 'person', mode, ...(member ? { role: member.role, ...(member.scopes ? { scopes: member.scopes } : {}) } : {}), ...(accountRole ? { account_role: accountRole } : {}) };
  }
  // After the membership check, so a sandbox's existence is told only to those who see it.
  if (mode === 'live' && company.sandbox_only) {
    // A live key reads the shared metadata of its account's sandboxes (it lists them); a session asked for live.
    if (!options.shared || principal.type !== 'api_key') throw new ProblemError('sandbox_only');
    mode = 'test';
  }
  const live = mode === 'live' ? tenantScope({ account: company.account, company: company.id, mode: 'live' }) : undefined;
  return { principal, actor, company, mode, scope: live ?? test, scopes: { test, ...(live ? { live } : {}) }, subject };
}

/** Shared administration belongs to the home partition. These helpers mint scopes only after checking
 * a verified mailbox pointer or company membership. The caller cannot supply an account ID.
 */
export function administrationCompany(request: FastifyRequest) {
  const principal = request.principal!;
  if (principal.type === 'api_key' && principal.mode !== 'manage') throw new ProblemError('permission_denied');
  const company = principal.type === 'api_key' ? principal.company : companyHeader(request);
  if (!company) throw new ProblemError('company_required');
  return company;
}

export function administrationScopes(access: CompanyAccess) {
  const { company } = access;
  return { scope: tenantScope({ account: company.account, company: company.id, mode: company.sandbox_only ? 'test' : 'live' }), account: accountScope(company.account) };
}

/** Management endpoints all bind to one explicitly chosen company. Only account administrators
 * can ask to manage the account's own keys, and a management key never crosses this boundary.
 */
export async function accessManager(request: FastifyRequest, repository: Repository, permission: ManagementScope,
  company: string, owner: 'company' | 'account' = 'company') {
  const access = await companyAccess(request, repository, { company });
  const principal = access.principal;
  let grantor: Grantor;
  if (principal.type === 'api_key') {
    if (owner !== 'company' || principal.mode !== 'manage' || !principal.management || !principal.presentedDigest
      || !managementAllows(principal.management, permission)) throw new ProblemError('permission_denied');
    grantor = principal.management;
  } else {
    if (access.subject.kind !== 'person') throw new ProblemError('permission_denied');
    const { role, account_role } = access.subject;
    const authority = owner === 'company' && (role === 'owner' || role === 'admin') ? role : account_role;
    if (!authority) throw new ProblemError('permission_denied');
    grantor = { role: authority, subject: principal.subject };
  }
  return { ...access, ...administrationScopes(access), grantor,
    ...(principal.type === 'api_key' ? { presentedDigest: principal.presentedDigest } : {}) };
}

export async function mailboxInvitations(repository: Repository, email: string, id?: string) {
  const pointers = await repository.team.inbox(email, id);
  const items = [];
  while (pointers.length) {
    const rows = await Promise.all(pointers.splice(0, 15).map(async pointer => {
      const company = await repository.companyRecord(pointer.company);
      if (!company) return [];
      const scope = tenantScope({ account: company.account, company: company.id, mode: company.sandbox_only ? 'test' : 'live' });
      const invite = await repository.team.invitation(scope, pointer.id, email);
      return invite ? [{ company, scope, invite }] : [];
    }));
    items.push(...rows.flat());
  }
  return items;
}

/** An account-level request (`GET`/`POST /v1/companies`), resolved. `account` is absent when a user has none yet. */
export interface AccountAccess {
  readonly principal: Principal;
  readonly actor: Actor;
  readonly account?: string;
  readonly subject: AuthzSubject;
}

/**
 * The account an account-level request acts for: the key's account; or, for a session, the account named by the
 * request where the user holds an account role. Without one, a list (`read`) acts for the only account where the user
 * holds an account role, a creation (`create`) for the only one they own: an `account_admin` of someone else's account
 * creates in their own (a new one when they own none, §2.1.2). A user with several must name one
 * (`400 account_required`); a user with none has no account yet. An account the user holds no role in is not found.
 */
export async function accountAccess(request: FastifyRequest, repository: Repository, requested?: string, purpose: 'read' | 'create' = 'read'): Promise<AccountAccess> {
  const principal = request.principal!;
  if (principal.type === 'api_key') {
    if (principal.mode === 'manage') throw new ProblemError('permission_denied');
    if (requested !== undefined && requested !== principal.account) throw notFound();
    return { principal, actor: actorOf(principal), account: principal.account, subject: keySubject(principal) };
  }
  let account = requested;
  if (account === undefined) {
    const mirrors = [...new Set((await repository.memberships(principal.subject)).filter(membership => membership.company === undefined).map(membership => membership.account))];
    // The role of each comes from the account's own member item, never from the user's side.
    const roles = await Promise.all(mirrors.map(async id => ({ id, role: await repository.accountRole(accountScope(id), principal.subject) })));
    const held = roles.filter(({ role }) => purpose === 'create' ? role === 'account_owner' : role !== undefined).map(({ id }) => id);
    if (held.length > 1) throw new ProblemError('account_required');
    account = held[0];
  }
  if (account === undefined) return { principal, actor: actorOf(principal), subject: { kind: 'person', mode: 'live' } };
  // The role comes from the account's own (stamped) member item, not from the user's side.
  const role: AccountRole | undefined = ACCOUNT_ID.test(account) ? await repository.accountRole(accountScope(account), principal.subject) : undefined;
  if (!role) throw notFound();
  return { principal, actor: actorOf(principal), account, subject: { kind: 'person', mode: 'live', account_role: role } };
}

/** The scope of the account a request acts for (after `accountAccess`). */
export const accountScopeOf = (access: AccountAccess & { account: string }): AccountScope => accountScope(access.account);

/**
 * The scopes of a company being created (§4.7): new IDs, in the request's account or a new one. A developer sandbox
 * is created from test (it has no live partition), any other company from live, which also seeds the test copy.
 */
export function creationScope(access: AccountAccess, sandbox: boolean, now = Date.now()): { scope: TenantScope; test: TenantScope; account: AccountScope } {
  const ids = { account: access.account ?? `acct_${ulid(now)}`, company: `cmp_${ulid(now)}` };
  const test = tenantScope({ ...ids, mode: 'test' });
  return { scope: sandbox ? test : tenantScope({ ...ids, mode: 'live' }), test, account: accountScope(ids.account) };
}

/**
 * Whether the credential sees `company` now: its key's account (and company), or a membership of the company or an
 * account role in its account. An idempotent replay checks it again (§5.1: what it cannot see is not found).
 */
export async function sees(principal: Principal, company: Company, repository: Repository): Promise<boolean> {
  if (principal.type === 'api_key') return company.account === principal.account && (principal.company === undefined || principal.company === company.id);
  const test = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const [member, accountRole] = await Promise.all([repository.companyMember(test, principal.subject), repository.accountRole(accountScope(company.account), principal.subject)]);
  return member !== undefined || accountRole !== undefined;
}

/** The person's memberships, for `GET /v1/me`: accounts and companies, each confirmed by its own member item. */
export async function membershipsOf(subject: string, repository: Repository) {
  const memberships = await repository.memberships(subject);
  const accounts = await Promise.all(memberships.filter(membership => membership.company === undefined).map(async membership => {
    const scope = accountScope(membership.account);
    const [account, role] = await Promise.all([repository.account(scope), repository.accountRole(scope, subject)]);
    return account && role ? [{ id: account.id, name: account.name, kind: account.kind, role }] : [];
  }));
  const inherited = new Set(accounts.flat().map(account => account.id));
  const links = await Promise.all([...inherited].map(id => repository.portfolio(accountScope(id))));
  const ids = new Set([...memberships.flatMap(m => m.company ? [m.company] : []), ...links.flat()]);
  // Keep the number of simultaneous DynamoDB calls bounded even for a large practice.
  const companies = [];
  const remaining = [...ids];
  while (remaining.length) {
    const rows = await Promise.all(remaining.splice(0, 20).map(async id => {
      const company = await repository.companyRecord(id);
      if (!company) return [];
      const member = await repository.companyMember(tenantScope({ account: company.account, company: id, mode: 'test' }), subject);
      const admin = inherited.has(company.account);
      const role: CompanyRole | undefined = admin && member?.role !== 'owner' ? 'admin' : member?.role;
      return role ? [{ id, account: company.account, display_name: company.display_name, sandbox_only: company.sandbox_only,
        live_status: company.live_status, role, ...(!admin && member?.access_expires_at ? { access_expires_at: member.access_expires_at } : {}),
        ...(!admin && member?.scopes ? { scopes: member.scopes } : {}) }] : [];
    }));
    companies.push(...rows.flat());
  }
  return { accounts: accounts.flat(), companies };
}
