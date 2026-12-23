import { boundV1, unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';

/** Recheck the actor and fiscal profile before relying on or writing evidence. */
export function useArchiveOperator(company: string) {
  const { api, mode, check, session } = useBilling(company);
  const { owner, manages } = useRights();
  return async function operator(signal: AbortSignal) {
    if (session) await assertCurrent(session, signal);
    const [me, profile] = await Promise.all([unwrap(boundV1().GET('/v1/me', { signal })),
      unwrap(api.GET('/v1/company/profile', { params: { query: { mode } }, signal }))]);
    const current = me.memberships?.companies.find(grant => grant.id === company);
    if (me.credential.type !== 'session' || !me.user?.subject || !current ||
        current.role !== (owner ? 'owner' : manages ? 'admin' : 'accountant') ||
        (session && session.subject !== me.user.subject) || check(profile).company !== company) throw new LocalizedError('direct.changed');
    return { subject: me.user.subject, role: current.role, account: current.account, vat: profile.profile.identity.vat_number, version: profile.version };
  };
}
