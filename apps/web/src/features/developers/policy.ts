import { mayDelegate, needsCeiling, type ManagementScope, type OperationScope } from '@openfatture/domain/access';
import type { components } from '@/api/v1-schema';

export type Installation = components['schemas']['AppInstallation'];
export type Key = components['schemas']['ApiKey'];
export type Issued = components['schemas']['ApiKeyIssued'];
export type Policy = components['schemas']['ApiKeyCreateRequest'];
export type Owner = 'company' | 'account';
export type Target = { owner: Owner; company: string; id: string; name: string; sandbox: boolean; management: boolean; installation?: Installation };
export type Change = { action: 'create'; starter?: boolean } | { action: 'rotate' | 'revoke'; item: Key };
export type Mode = NonNullable<Key['mode']>;
export type Expiry = 'grant' | '30' | '90' | '365' | 'custom' | 'never';
export type Settings = {
  name: string; kind: Key['kind']; mode: Mode; expiry: Expiry; custom: string; agent: boolean;
  permissions: OperationScope[]; companies: ('companies:read' | 'companies:write')[];
  actions: ManagementScope[]; ceiling: OperationScope[]; modes: Mode[];
};

export const defaults: Settings = {
  name: '', kind: 'operational', mode: 'test', expiry: '90', custom: '', agent: false,
  permissions: ['invoices:read'], companies: [], actions: [], ceiling: [], modes: ['test'],
};

export function firstSaleSettings(target: Target, name: string): Settings {
  if (!target.sandbox || target.owner !== 'company' || target.installation) return defaults;
  return { ...defaults, name, expiry: '30',
    permissions: ['company:read', 'invoices:write', 'invoices:issue', 'invoices:send'] };
}

export const delegatesKeys = (actions: readonly ManagementScope[]) => actions.includes('keys:create') || actions.includes('keys:rotate');
export const toggle = <T>(list: T[], value: T): T[] => list.includes(value) ? list.filter(item => item !== value) : [...list, value];

const allowedForAgent = (scope: string) => !scope.startsWith('webhooks:') && !scope.startsWith('collections:') && !scope.startsWith('communications:') && !['usage:read', 'received_invoices:review', 'exports:read', 'invoice_imports:write', 'company:write', 'companies:write', 'invoices:issue', 'invoices:send', 'transmissions:write'].includes(scope);
export function restrictAgent(settings: Settings): Settings {
  return {
    ...settings, agent: true,
    permissions: settings.permissions.filter(allowedForAgent),
    companies: settings.companies.filter(allowedForAgent),
  };
}

/** Freeze the exact bytes for review and any subsequent retries, including a relative expiry. The server
 * rechecks all constraints. Only send fields that are visible for this kind of credential and target. */
export function prepare(settings: Settings, target: Target, now: number): Policy | 'nameError' | 'dateError' | 'scopeError' | 'modeError' | 'ceilingError' {
  const { expiry, custom, kind, mode, permissions, actions, ceiling, modes, agent } = settings;
  const name = settings.name.trim();
  if (!name || name.length > 80 || /[\p{Cc}\p{Cf}]|of_(test|live|manage)_[A-Za-z0-9]{16}/iu.test(name)) return 'nameError';
  const app = target.installation;
  if (app && (app.company !== target.company || target.owner !== 'company' || !target.management || app.status !== 'active' ||
      kind !== 'operational' || agent || mode !== (app.livemode ? 'live' : 'test') || !mayDelegate(app.scopes, permissions))) return 'scopeError';
  if (expiry === 'grant' && !app?.expires_at) return 'dateError';
  const date = expiry === 'grant' ? Date.parse(app!.expires_at!) : expiry === 'custom' ? new Date(custom).getTime() : expiry === 'never' ? null : now + Number(expiry) * 86_400_000;
  if (date !== null && (!Number.isFinite(date) || date <= now || date >= Date.UTC(10000, 0))) return 'dateError';
  if (app?.expires_at && (date === null || date > Date.parse(app.expires_at))) return 'dateError';
  const common = { name, kind, ...(app ? { installation: app.id } : {}), expires_at: date === null ? null : new Date(date).toISOString() };
  if (kind === 'management') {
    if (!target.management || target.owner !== 'company' || !actions.length) return 'scopeError';
    const delegate = needsCeiling(actions);
    const children = delegatesKeys(actions);
    if (delegate && !ceiling.length) return 'ceilingError';
    if (children && (!modes.length || (target.sandbox && modes.includes('live')))) return 'modeError';
    return { ...common, scopes: actions, ...(delegate && { grantable_scopes: ceiling }), ...(children && { grantable_modes: modes }) };
  }
  if (target.sandbox && mode === 'live') return 'modeError';
  const scopes = [...permissions, ...(target.owner === 'account' ? settings.companies : [])];
  if (scopes.includes('received_invoices:review') && !scopes.includes('received_invoices:read')) return 'scopeError';
  if (!scopes.length || scopes.length > 19 || (target.owner === 'account' && scopes.some(scope => scope.startsWith('webhooks:') || scope.startsWith('collections:') || scope.startsWith('communications:') || scope === 'usage:read' || scope === 'exports:read' || scope === 'invoice_imports:write')) || (scopes.includes('invoice_imports:write') && !scopes.includes('exports:read')) || (agent && !scopes.every(allowedForAgent))) return 'scopeError';
  return { ...common, scopes, mode, agent };
}

export const hasLive = (policy: Policy | Key) => policy.mode === 'live' || policy.grantable_modes?.includes('live') === true;
export const needsConfirmation = (target: Target, policy: Policy) =>
  policy.kind === 'management' || policy.expires_at === null || hasLive(policy) || target.owner === 'account';
