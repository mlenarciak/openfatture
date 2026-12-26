import { boundV1, unwrap } from '@/api/v1-client';
import { canonical } from '@/lib/checksum';
import { rightsFor, useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { changed } from './statement-model';

export type Operator = { subject: string; grant: string };

export function useStatements(company: string) {
  const { api, live, mode, session, keys } = useBilling(company);
  const { statements, importStatements, matchStatements, history } = useRights();
  const prefix = [...keys.balances(company), 'statements'];
  async function operator(signal: AbortSignal, expected?: Operator) {
    if (session) await assertCurrent(session, signal);
    const me = await unwrap(boundV1().GET('/v1/me', { signal }));
    const current = me.memberships?.companies.find(grant => grant.id === company);
    if (!statements || signal.aborted || me.credential.type !== 'session' || !current || !me.user?.subject ||
        (session && session.subject !== me.user.subject) || (live && current.sandbox_only !== false)) throw changed();
    const effective = rightsFor(current);
    if (!effective.statements || effective.history !== history || effective.importStatements !== importStatements || effective.matchStatements !== matchStatements) throw changed();
    const who = { subject: me.user.subject, grant: canonical(current) };
    if (expected && (expected.grant !== who.grant || expected.subject !== who.subject)) throw changed();
    return who;
  }
  return { company, live, mode, api, prefix, operator, importStatements, matchStatements };
}
export type StatementContext = ReturnType<typeof useStatements>;
