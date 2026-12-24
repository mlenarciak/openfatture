import { useEffect, useRef, useState } from 'react';
import { boundV1, unwrap } from '@/api/v1-client';
import { canonical } from '@/lib/checksum';
import { LocalizedError } from '@/i18n';
import { rightsFor, useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';

export function useCommercial(company: string, area: 'quotes' | 'deliveries' | 'recurring' | 'foreign' | 'compare' = 'quotes') {
  const billing = useBilling(company);
  const { session, live } = billing;
  const rights = useRights();
  async function operator(signal: AbortSignal, previous?: Operator) {
    if (session) await assertCurrent(session, signal);
    const me = await unwrap(boundV1().GET('/v1/me', { signal }));
    const current = me.memberships?.companies.find(grant => grant.id === company);
    if (signal.aborted || me.credential.type !== 'session' || !me.user?.subject || !current ||
        (session && session.subject !== me.user.subject) || (live && current.sandbox_only !== false)) throw new LocalizedError('direct.changed');
    const who = { subject: me.user.subject, grant: canonical(current) };
    const effective = rightsFor(current);
    if (!effective[area] || (area === 'compare' && effective.issue !== rights.issue) ||
        (area === 'foreign' && effective.recordForeign !== rights.recordForeign) ||
        effective.manageRecurring !== rights.manageRecurring || effective.prepareRecurring !== rights.prepareRecurring ||
        (area === 'recurring' && effective.owner !== rights.owner) || effective.writeDelivery !== rights.writeDelivery || effective.issueDelivery !== rights.issueDelivery ||
        effective.dispatchDelivery !== rights.dispatchDelivery || effective.prepareBilling !== rights.prepareBilling ||
        effective.readBilling !== rights.readBilling || effective.prepareQuote !== rights.prepareQuote || effective.decideQuote !== rights.decideQuote ||
        effective.convertQuote !== rights.convertQuote || effective.customers !== rights.customers || effective.invoices !== rights.invoices ||
        (previous && (previous.grant !== who.grant || previous.subject !== who.subject))) throw new LocalizedError('direct.changed');
    return who;
  }
  return { ...billing, company, operator, rights };
}
export type Commercial = ReturnType<typeof useCommercial>;
export type Operator = { subject: string; grant: string };

/** A single action in flight. Navigation cancels work before a write and ignores late replies. */
export function useReviewedWrite() {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  useEffect(() => () => pending.current?.abort(), []);
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    setBusy(true);
    setFailure(undefined);
    try { await work(controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error : new LocalizedError('direct.changed'));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { run, busy, failure, clear: () => setFailure(undefined) };
}
