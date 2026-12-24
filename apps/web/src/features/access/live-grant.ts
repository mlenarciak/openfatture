import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { isCompany } from '../onboarding/company-model';
import { rightsFor, type Membership } from './rights';

type Grant = components['schemas']['LiveWorkspace'];
type Profile = components['schemas']['FiscalProfile'];
export type TeamStatus = { stage: 'active'; grant: Grant; company: { id: string }; fiscal?: Profile };
const changed = () => new LocalizedError('direct.changed');

/** A choice belongs to the current signed-in page, person, business and grant. Never a URL switch
 * or a persisted mode shared by other people in the browser. Owners have their separate default. */
export function liveChoice(company?: Membership, subject?: string) {
  if (!company || !subject || company.role === 'owner' || company.sandbox_only !== false || company.live_status !== 'active') return;
  if (company.access_expires_at && !(Date.parse(company.access_expires_at) > Date.now())) return;
  const { profile, invoices, received, customers, products, quotes, deliveries } = rightsFor(company);
  if (profile || invoices || received || customers || products || quotes || deliveries) {
    return JSON.stringify([subject, company.account, company.id, company.role, company.scopes, company.access_expires_at]);
  }
}

/** A human approval must show the issuer, customer, date, total and destination. Narrow grants can still
 * draft or read a file. Never infer profile access from an invoicing permission. */
export function liveRights(company: Membership) {
  const rights = rightsFor(company);
  return { ...rights, editProfile: rights.manages && rights.editProfile,
    ...(rights.profile && rights.invoices ? {} : { issue: false, send: false }) };
}

export function currentWorkspace(company: Membership, subject: string, grant: Grant) {
  return !!subject && company.sandbox_only === false && company.live_status === 'active' &&
    (!company.access_expires_at || Date.parse(company.access_expires_at) > Date.now()) && grant.object === 'live_workspace' && grant.livemode === true &&
    grant.company === company.id && grant.account === company.account && subject === grant.subject && grant.role === company.role &&
    JSON.stringify(company.scopes ?? null) === JSON.stringify(grant.scopes) &&
    (company.access_expires_at ?? null) === grant.access_expires_at && /^[a-f0-9]{64}$/.test(grant.revision) &&
    (rightsFor(company).profile ? Number.isSafeInteger(grant.profile_version) && grant.profile_version! > 0 : grant.profile_version === null);
}

export function acceptsGrant(company: Membership, subject: string, grant: Grant) {
  return !!liveChoice(company, subject) && currentWorkspace(company, subject, grant);
}

export async function inspectTeam(company: Membership, subject: string, signal?: AbortSignal): Promise<TeamStatus> {
  if (!liveChoice(company, subject)) throw changed();
  const api = boundV1(company.id, 'live');
  const grant = await unwrap(api.GET('/v1/live_workspace', { signal }));
  if (!acceptsGrant(company, subject, grant)) throw changed();
  const status: TeamStatus = { stage: 'active', company: { id: company.id }, grant };
  if (grant.profile_version === null) return status;
  const fiscal = await unwrap(api.GET('/v1/company/profile', { params: { query: { mode: 'live' } }, signal }));
  if (fiscal.object !== 'fiscal_profile' || fiscal.livemode !== true || fiscal.company !== company.id ||
    fiscal.version !== grant.profile_version || !(isCompany(fiscal.profile) ||
      (fiscal.profile.segment === 'forfettario' && fiscal.profile.legal_form === 'individual' && fiscal.profile.tax_regime === 'RF19'))) throw changed();
  return { ...status, fiscal };
}
