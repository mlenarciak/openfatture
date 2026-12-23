import { createContext, useContext } from 'react';
import { boundV1, unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { inspectPersonal, type PersonalStatus } from '../access/personal-status';
import { inspectTeam, liveChoice, type TeamStatus } from '../access/live-grant';
import type { Membership } from '../access/rights';
import { directKeys, keys, type Customer, type Invoice } from './model';

type Session = { subject: string; owner: Membership; opened: PersonalStatus | TeamStatus };
export async function inspectEntry(owner: Membership, subject: string, signal?: AbortSignal) {
  return owner.role === 'owner' ? inspectPersonal(owner, signal) : inspectTeam(owner, subject, signal);
}
export const DirectSession = createContext<Session | undefined>(undefined);
export const entryKey = (owner: Membership, subject: string) => ['v1', owner.id, 'live', 'direct', 'entry', subject, owner.account, liveChoice(owner, subject) ?? 'owner'] as const;

/** Recheck the authorization and profile from the server at the last human decision. */
export async function assertCurrent({ subject, owner, opened }: Session, signal: AbortSignal) {
  if ('grant' in opened) {
    const current = await inspectTeam(owner, subject, signal);
    if (opened.grant.revision !== current.grant.revision) throw new LocalizedError('direct.changed');
    return;
  }
  const [me, current] = await Promise.all([
    unwrap(boundV1().GET('/v1/me', { signal })),
    inspectPersonal(owner, signal),
  ]);
  if (me.credential.type !== 'session' || !subject || me.user?.subject !== subject ||
      !me.memberships?.companies.some(item => item.id === owner.id && item.account === owner.account &&
      item.role === 'owner' && item.sandbox_only === false && item.live_status === 'active') ||
      current?.stage !== 'active' || current.fiscal.version !== opened.fiscal.version ||
      current.company.updated !== opened.company.updated || current.activated !== opened.activated ||
      current.fiscal.profile.tax_regime !== opened.fiscal.profile.tax_regime ||
      current.company.vat_verification.verified_at !== opened.company.vat_verification.verified_at ||
      current.fiscal.profile.identity.vat_number !== opened.fiscal.profile.identity.vat_number ||
      current.fiscal.profile.identity.tax_code !== opened.fiscal.profile.identity.tax_code) {
    throw new LocalizedError('direct.changed');
  }
}

/** Pin clients and keys together at render time. A late save must never look up a new selection. */
export function useBilling(company: string) {
  const session = useContext(DirectSession);
  if (session && (session.owner.id !== company || session.opened.stage !== 'active' ||
      session.opened.company.id !== company || (session.opened.fiscal && session.opened.fiscal.company !== company))) {
    throw new LocalizedError('personalReview.mismatch');
  }
  const live = !!session;
  const mode = live ? 'live' : 'test';
  const api = boundV1(company, mode);
  const check = <T extends { livemode: boolean }>(data: T): T => {
    if (data.livemode !== live) throw new LocalizedError('personalReview.mismatch');
    return data;
  };
  const recordAt = <T extends Invoice | Customer>(record: T, id: string) => {
    if (!record.id || record.id !== id) throw new LocalizedError('direct.changed');
    return check(record);
  };
  return { session, live, mode, api, keys: live ? directKeys : keys, check, invoiceAt: recordAt<Invoice>, customerAt: recordAt<Customer> } as const;
}
