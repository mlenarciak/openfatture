/**
 * Authorization (plan §5.2, PR-25): the account and company roles, API key scopes and the actions of the matrix.
 * A handler asks `authorize` before it builds a unit of work and passes the unit only the capability the decision
 * names (`administer`); the unit of work still refuses anything outside the scope's zones, whatever it is granted
 * (repo/unit-of-work.ts). The owner-only actions are decided here, since the unit of work cannot tell an owner from
 * an admin. Later PRs add their routes to the matrix harness (test/authz-matrix.test.ts), never new rules elsewhere.
 */
import { READ_GRANTS } from '@openfatture/domain/access';
import type { AccountRole, Administration, Company, CompanyRole, Mode } from '../repo/index.js';
import { ProblemError } from './errors/problem.js';

/** Who asks: a person with their company and account roles and the session's mode, or an API key. */
export type AuthzSubject =
  | { readonly kind: 'person'; readonly mode: Mode; readonly role?: CompanyRole; readonly scopes?: readonly string[]; readonly account_role?: AccountRole }
  | { readonly kind: 'key'; readonly mode: Mode; readonly owner: 'company' | 'account'; readonly scopes: readonly string[] | null; readonly agent: boolean };

/** Facts of the request a conditional cell of §5.2 needs. */
export interface AuthzContext {
  /** The person created the draft or invoice ("member (own)", "never their own invoice when 4-eyes is on"). */
  readonly own?: boolean;
  /** The company requires approval before sending (`approval_required`). */
  readonly approval_required?: boolean;
  /** Admins may only change non-privileged company roles. */
  readonly target_role?: CompanyRole;
  /** The new role, or null for a removal. Only owners may grant owner or admin. */
  readonly new_role?: CompanyRole | null;
}

type Cell = true | 'own' | 'no_approval_required' | 'not_own_when_four_eyes' | 'non_privileged_target';
interface Rule {
  /** The company roles that may act, always (`true`) or under a condition of the request. */
  readonly roles: Partial<Record<CompanyRole, Cell>>;
  /** Account-level actions: the account roles act, company roles do not. */
  readonly accountLevel?: true;
  /** The API keys that may act: a scope among `scopes` (an unrestricted key has every scope); `never`: people only. */
  readonly keys: 'never' | { readonly scopes: readonly string[]; readonly account?: true; readonly approval?: true };
  /** Writes what live reads: live credentials only (a live key, or a session in `OpenFatture-Mode: live`). */
  readonly live?: true;
  /** What the unit of work is granted once allowed. */
  readonly administer?: Administration;
}

const ALL: Rule['roles'] = { owner: true, admin: true, member: true, approver: true, accountant: true, viewer: true };
const WRITERS: Rule['roles'] = { owner: true, admin: true, member: true, approver: true };
const ADMINS: Rule['roles'] = { owner: true, admin: true };
const OWNER: Rule['roles'] = { owner: true };

/** The matrix of §5.2, one rule per action. */
export const AUTHZ_RULES = Object.freeze({
  // Read invoices / received / customers (`*:read`), and the company itself and its profiles.
  // As for customers and products, `invoices:write` includes reading them: a write answers with the invoice (amended in PR-31a).
  'invoices.read': { roles: ALL, keys: { scopes: READ_GRANTS['invoices:read'] } },
  'received_invoices.review': { roles: WRITERS, keys: { scopes: ['received_invoices:review'] } },
  'received_invoices.read': { roles: ALL, keys: { scopes: ['received_invoices:read'] } },
  // A key's write scope of customers or products includes reading them, as a Stripe restricted key's Write includes
  // Read: a write answers with the object written (amended in PR-28).
  'customers.read': { roles: ALL, keys: { scopes: READ_GRANTS['customers:read'] } },
  'company.read': { roles: ALL, keys: { scopes: READ_GRANTS['company:read'] } },
  'customers.write': { roles: WRITERS, keys: { scopes: ['customers:write'] } },
  /** The product catalogue (§2.1.6; amended in PR-28): read like customers, written by the writers. */
  'products.read': { roles: ALL, keys: { scopes: READ_GRANTS['products:read'] } },
  'products.write': { roles: WRITERS, keys: { scopes: ['products:write'] } },
  'drafts.write': { roles: WRITERS, keys: { scopes: ['invoices:write'] } },
  'drafts.delete': { roles: { owner: true, admin: true, member: 'own', approver: true }, keys: { scopes: ['invoices:write'] } },
  /** Finalize, reopen, void; the first download of a live invoice's XML, which fixes its number as issued (PR-31b). */
  'invoices.finalize': { roles: WRITERS, keys: { scopes: ['invoices:issue'] } },
  /** Send to SdI, the fiscal act: agent keys need approval. */
  'invoices.send': { roles: { owner: true, admin: true, member: 'no_approval_required', approver: 'not_own_when_four_eyes' }, keys: { scopes: ['invoices:send'], approval: true } },
  /** Credit and debit notes: a member as for send. */
  'invoices.notes': { roles: { owner: true, admin: true, member: 'no_approval_required', approver: true }, keys: { scopes: ['invoices:send'], approval: true } },
  'invoice_submissions.preview': { roles: WRITERS, keys: { scopes: ['invoice_submissions:read'] } },
  'transmissions.acknowledge': { roles: WRITERS, keys: { scopes: ['transmissions:write'] } },
  'delivery_notes.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['delivery_notes:read'] } },
  'delivery_notes.write': { roles: WRITERS, keys: { scopes: ['delivery_notes:write'] } },
  'delivery_notes.issue': { roles: WRITERS, keys: { scopes: ['delivery_notes:issue'] } },
  'self_invoices.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['self_invoices:read'] } },
  'self_invoices.write': { roles: WRITERS, keys: { scopes: ['self_invoices:write'] } },
  'recurring_invoices.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['recurring_invoices:read'] } },
  'recurring_invoices.write': { roles: WRITERS, keys: { scopes: ['recurring_invoices:write'] } },
  'quotes.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['quotes:read'] } },
  'quotes.write': { roles: WRITERS, keys: { scopes: ['quotes:write'] } },
  'quotes.decide': { roles: WRITERS, keys: { scopes: ['quotes:decide'] } },
  'statements.read': { roles: { ...ADMINS, member: true, accountant: true }, keys: { scopes: READ_GRANTS['statements:read'] } },
  'statements.write': { roles: { ...ADMINS, member: true }, keys: { scopes: ['statements:write'] } },
  'communications.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['communications:read'] } },
  'communications.write': { roles: WRITERS, keys: { scopes: ['communications:write'] } },
  'collections.read': { roles: { ...WRITERS, accountant: true }, keys: { scopes: READ_GRANTS['collections:read'] } },
  'collections.write': { roles: WRITERS, keys: { scopes: ['collections:write'] } },
  'invoice_imports.write': { roles: ADMINS, keys: { scopes: ['invoice_imports:write'] } },
  'receiving_route.history': { roles: ADMINS, keys: 'never' },
  'receiving_route.observe': { roles: OWNER, keys: 'never' },
  'historical_credit.review': { roles: OWNER, keys: 'never' },
  'preservation.policy': { roles: OWNER, keys: 'never' },
  'preservation.observe': { roles: ADMINS, keys: 'never' },
  'numbering.propose': { roles: ADMINS, keys: 'never' },
  'numbering.approve': { roles: OWNER, keys: 'never' },
  'request_logs.read': { roles: ADMINS, keys: 'never' },
  'installations.read': { roles: ADMINS, keys: 'never' },
  'installations.manage': { roles: OWNER, keys: 'never' },
  'usage.read': { roles: { ...ADMINS, accountant: true }, keys: { scopes: ['usage:read'] } },
  'exports.read': { roles: { owner: true, admin: true, accountant: true }, keys: { scopes: ['exports:read'] } },
  'profile.live.write': { roles: ADMINS, keys: { scopes: ['company:write'] }, live: true, administer: 'company' },
  'profile.test.write': { roles: { owner: true, admin: true, member: true }, keys: { scopes: ['company:write'] } },
  /** `reset_from_live` reads the live profile and rewrites the test copy, from a live unit. */
  'profile.test.reset': { roles: { owner: true, admin: true, member: true }, keys: { scopes: ['company:write'] }, live: true, administer: 'company' },
  /** Company settings (`PATCH /v1/companies/{id}`). */
  'company.settings.write': { roles: ADMINS, keys: { scopes: ['company:write'] }, administer: 'company' },
  'members.manage': { roles: { owner: true, admin: 'non_privileged_target' }, keys: 'never', administer: 'company' },
  'api_keys.manage': { roles: ADMINS, keys: 'never', administer: 'company' },
  'events.read': { roles: ALL, keys: { scopes: ['events:read'] } },
  'webhooks.read': { roles: ADMINS, keys: { scopes: ['webhooks:write', 'webhooks:replay'] } },
  'webhooks.replay': { roles: ADMINS, keys: { scopes: ['webhooks:replay'] } },
  'webhooks.manage': { roles: ADMINS, keys: { scopes: ['webhooks:write'] }, administer: 'company' },
  /** An account's companies: account roles, account keys. */
  'companies.read': { roles: {}, accountLevel: true, keys: { scopes: ['companies:read'], account: true } },
  'companies.create': { roles: {}, accountLevel: true, keys: { scopes: ['companies:write'], account: true }, administer: 'account' },
  'activation_links.create': { roles: {}, accountLevel: true, keys: { scopes: ['companies:write'], account: true }, administer: 'account' },
  // Owner only, never with a key.
  'vat_verification.request': { roles: OWNER, keys: 'never', administer: 'company' },
  'bindings.manage': { roles: OWNER, keys: 'never', administer: 'company' },
  'live.activate': { roles: OWNER, keys: 'never', administer: 'company' },
  'company.delete': { roles: OWNER, keys: 'never', administer: 'company' },
} satisfies Record<string, Rule>);
export type Action = keyof typeof AUTHZ_RULES;
export const ACTIONS = Object.freeze(Object.keys(AUTHZ_RULES) as Action[]);

export type Decision =
  | { readonly allowed: true; readonly administer?: Administration; readonly approval?: true }
  | { readonly allowed: false; readonly code: 'permission_denied' | 'live_credentials_required' };

function cell(value: Cell | undefined, context: AuthzContext): boolean {
  switch (value) {
    case undefined: return false;
    case true: return true;
    case 'own': return context.own === true;
    case 'no_approval_required': return context.approval_required === false;
    // Known facts only: without approval required, or with it on another person's invoice.
    case 'not_own_when_four_eyes': return context.approval_required === false || (context.approval_required === true && context.own === false);
    // An admin may only grant and modify non-privileged roles.
    case 'non_privileged_target': return context.target_role !== undefined && context.target_role !== 'owner' && context.target_role !== 'admin'
      && context.new_role !== undefined && context.new_role !== 'owner' && context.new_role !== 'admin';
  }
}

/**
 * What §5.2 allows `subject` to do. Account roles act as `admin` on every company of the account, except where only
 * the owner may (§5.2 "Account roles"). Conditional cells fail closed: an unknown condition is a refusal.
 */
export function authorize(subject: AuthzSubject, action: Action, context: AuthzContext = {}): Decision {
  const rule: Rule = AUTHZ_RULES[action];
  if (!rule) return { allowed: false, code: 'permission_denied' };
  let approval = false;
  if (subject.kind === 'person') {
    const allowed = rule.accountLevel ? subject.account_role !== undefined
      : cell(rule.roles[subject.role!], context) || (subject.account_role !== undefined && cell(rule.roles.admin, context));
    // Existing unrestricted staff need an explicit assignment for bank entries, delivery notes and offer decisions.
    if ((action.startsWith('self_invoices.') || action.startsWith('recurring_invoices.') || action.startsWith('statements.') || action.startsWith('delivery_notes.') || action === 'quotes.decide') && subject.role === 'member' && !subject.account_role && !subject.scopes) {
      return { allowed: false, code: 'permission_denied' };
    }
    // Custom grants can only narrow a person's role. Independent account administration still applies.
    if (subject.scopes && !subject.account_role && (rule.keys === 'never' || !rule.keys.scopes.some(grant => subject.scopes!.includes(grant)))) {
      return { allowed: false, code: 'permission_denied' };
    }
    if (!allowed) return { allowed: false, code: 'permission_denied' };
  } else {
    // A legacy unrestricted or account-level credential must never redirect another company's notifications.
    if ((action.startsWith('self_invoices.') || action.startsWith('recurring_invoices.') || action.startsWith('webhooks.') || action.startsWith('collections.') || action.startsWith('communications.') || action.startsWith('quotes.') || action.startsWith('delivery_notes.') || action.startsWith('statements.') || action === 'exports.read' || action === 'usage.read' || action === 'invoice_imports.write') && (subject.owner !== 'company' || subject.agent || subject.scopes === null)) {
      return { allowed: false, code: 'permission_denied' };
    }
    const keys = rule.keys;
    if (keys === 'never' || (keys.account && subject.owner !== 'account')) return { allowed: false, code: 'permission_denied' };
    if (subject.scopes !== null && !keys.scopes.some(scope => subject.scopes!.includes(scope))) return { allowed: false, code: 'permission_denied' };
    approval = keys.approval === true && subject.agent;
  }
  if (rule.live && subject.mode !== 'live') return { allowed: false, code: 'live_credentials_required' };
  return { allowed: true, ...(rule.administer ? { administer: rule.administer } : {}), ...(approval ? { approval: true as const } : {}) };
}

/** `authorize`, as a problem when refused. */
export function requirePermission(subject: AuthzSubject, action: Action, context: AuthzContext = {}): Extract<Decision, { allowed: true }> {
  const decision = authorize(subject, action, context);
  if (!decision.allowed) throw new ProblemError(decision.code);
  return decision;
}

/**
 * The live gate (§4.8, API-08): in live mode, `finalize` and `send` need an activated company, else
 * `403 live_mode_not_activated`. Test mode is never gated. PR-31 and PR-35 call it.
 */
export function requireLiveActivated(company: Pick<Company, 'live_status'>, mode: Mode): void {
  if (mode === 'live' && company.live_status !== 'active') throw new ProblemError('live_mode_not_activated');
}
