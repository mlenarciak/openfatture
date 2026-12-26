import { boundV1, unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';

export type Owner = { subject: string; company: string; live: boolean };
export type Preference = components['schemas']['WebhookNotification'];
type Choice = components['schemas']['WebhookNotificationRequest'];
const path = '/v1/webhook_notifications';
const mode = (live: boolean) => live ? 'live' as const : 'test' as const;
const changed = () => new LocalizedError('hookAlerts.changed');
const stamps = (value: string | null) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
const params = (owner: Owner) => ({ header: { 'OpenFatture-Company': owner.company, 'OpenFatture-Mode': mode(owner.live) } });

export function checkedPreference(owner: Owner, data: Preference, choice?: Choice) {
  if (data?.object !== 'webhook_notification' || data.company !== owner.company || data.livemode !== owner.live ||
      ![data.enabled, data.renewal_required, data.available, data.verification_pending].every(v => typeof v === 'boolean') ||
      !['it', 'en'].includes(data.locale) || !Number.isSafeInteger(data.version) || data.version < 0 ||
      ![data.updated, data.last_attempted_at, data.last_checked_at].every(stamps) ||
      ![null, 'unconfirmed', 'accepted'].includes(data.last_result) || !!data.last_attempted_at !== !!data.last_result ||
      (data.enabled && (!data.updated || !data.version || data.renewal_required)) ||
      (choice && (choice.version + 1 !== data.version || !data.updated || choice.enabled !== data.enabled ||
        data.renewal_required || choice.locale !== data.locale))) throw changed();
  return data;
}

export async function readPreference(owner: Owner, signal: AbortSignal) {
  const result = await unwrap(boundV1(owner.company, mode(owner.live)).GET(path, { params: params(owner), signal }));
  return checkedPreference(owner, result);
}

export async function savePreference(owner: Owner, choice: Choice, signal: AbortSignal) {
  // A tab may have remained open while the sign-in or the selected business changed.
  const me = await unwrap(boundV1().GET('/v1/me', { signal }));
  const grant = me.memberships?.companies.find(row => row.id === owner.company);
  if (signal.aborted || me.credential.type !== 'session' || me.user?.subject !== owner.subject ||
      grant?.role !== 'owner' || grant.scopes || grant.access_expires_at || (owner.live && grant.sandbox_only !== false)) throw changed();
  const response = await unwrap(boundV1(owner.company, mode(owner.live)).POST(path, { params: params(owner), signal, body: choice }));
  return checkedPreference(owner, response, choice);
}
