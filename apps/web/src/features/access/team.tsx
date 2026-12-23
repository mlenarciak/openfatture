import { lazy, Suspense, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, UserPlus } from 'lucide-react';
import { DRAFT_SCOPES, EMPLOYEE_SCOPES, type EmployeeScope } from '@openfatture/domain/access';
import { boundV1, unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { useI18n, type MessageKey } from '@/i18n';
import { CheckField, TextField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ifMatch } from '../invoices/model';
import { Pager, usePages } from '../invoices/pagination';
import { privileged, useRights, type Me, type Membership, type Role } from './rights';
import { useDeadline } from './access-clock';
import { TermField, useTerm } from './term-field';
import { GrantLabel, Header, Loading, Problem, TermStamp, Time } from './shared';
import { ScopeEditor } from './scopes';

type Member = components['schemas']['CompanyMember'];
type Invitation = components['schemas']['TeamInvitation'];
type Entry = components['schemas']['AccessEventList']['data'][number];
type Change = { action: 'invite' } | { action: 'edit' | 'remove'; member: Member } | { action: 'withdraw'; invitation: Invitation };
const AccessReview = lazy(() => import('./access-review'));
const Batch = lazy(() => import('./batch'));
type Tab = 'members' | 'pending' | 'batch' | 'report' | 'history';
const roles: Role[] = ['member', 'viewer', 'accountant', 'approver', 'admin', 'owner'];
const queryKey = (company: string) => ['v1', company, 'team'] as const;

export function Team({ me, company }: { me: Me; company: Membership }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [tab, setTab] = useState<Tab>('members');
  const [notice, setNotice] = useState<MessageKey>();
  const [change, setChange] = useState<Change>();
  function done(message: MessageKey) {
    setChange(undefined); setNotice(message);
    void cache.invalidateQueries({ queryKey: queryKey(company.id) });
    if (message === 'access.submitted' || message === 'access.in_app' || message === 'access.unavailable') setTab('pending');
  }
  return <div className="access-page">
    <Header title={t('access.team')} description={t('access.teamLead', { name: company.display_name })}>
      {tab !== 'batch' && tab !== 'report' && <Button onClick={() => setChange({ action: 'invite' })}><UserPlus data-icon="inline-start" aria-hidden="true" />{t('access.invite')}</Button>}
    </Header>
    <div className="access-tabs" role="group" aria-label={t('access.team')}>
      {(['members', 'pending', 'batch', 'report', 'history'] as const).map(item =>
        <Button key={item} variant="ghost" aria-pressed={tab === item} onClick={() => { setTab(item); setNotice(undefined); }}>{t(`access.tabs.${item}`)}</Button>)}
    </div>
    {notice && <p className={notice === 'access.unavailable' ? 'field-warning' : 'access-notice'} role="status">{t(notice)}</p>}
    {tab === 'members' ? <Members company={company.id} self={me.user?.subject} onChange={setChange} />
      : tab === 'pending' ? <Pending company={company.id} onChange={setChange} />
        : tab === 'batch' ? <Suspense fallback={<Loading />}><Batch key={company.id} me={me} company={company} /></Suspense>
          : tab === 'report' ? <Suspense fallback={<Loading />}><AccessReview key={`${company.id}-${me.user?.subject}`} me={me} company={company} /></Suspense>
            : <History company={company.id} />}
    {change && <TeamDialog company={company} change={change} close={() => setChange(undefined)} done={done} />}
  </div>;
}

function Members({ company, self, onChange }: { company: string; self?: string; onChange: (value: Change) => void }) {
  const { t } = useI18n();
  const { owner } = useRights();
  const pages = usePages(company);
  const list = useQuery({
    queryKey: [...queryKey(company), 'members', pages.cursor], refetchOnMount: 'always',
    queryFn: () => unwrap(boundV1().GET('/v1/companies/{company}/members', { params: { path: { company }, query: { cursor: pages.cursor } } })),
  });
  if (list.error) return <Problem error={list.error} retry={() => void list.refetch()} />;
  if (!list.data) return <Loading />;
  const inherited = list.data.account_access;
  return <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching}>
    <ul className="access-list">{list.data.data.map(member => {
      const mine = member.subject === self;
      const account = inherited.find(item => item.subject === member.subject);
      const editable = self && !mine && !account && (owner || !privileged(member.role));
      const display = member.email ?? member.subject;
      return <li className="access-row" key={member.subject}>
        <div>
          <strong>{display}</strong>{mine && <span> · {t('access.you')}</span>}
          {member.email && <p className="field-hint"><code>{member.subject}</code></p>}
          <GrantLabel grant={member} />
          {account && <p className="field-hint">{t('access.account')} · {t(`access.roles.${account.role}`)}</p>}
        </div>
        {editable && <div className="access-actions">
          <Button size="sm" variant="outline" onClick={() => onChange({ action: 'edit', member })}>{t('access.edit')}<span className="sr-only"> {display}</span></Button>
          <Button size="sm" variant="ghost" onClick={() => onChange({ action: 'remove', member })}>{t('access.remove')}<span className="sr-only"> {display}</span></Button>
        </div>}
      </li>;
    })}</ul>
    <Pager pages={pages} next={list.data.next_cursor} />
    {!!inherited.length && <section className="account-access">
      <h2>{t('access.account')}</h2>
      <p className="field-hint">{t('access.accountHint')}</p>
      <ul>{inherited.map(item => <li key={item.subject} className="access-row">
        <span>{item.subject === self ? t('access.you') : item.subject}</span><Badge variant="outline">{t(`access.roles.${item.role}`)}</Badge>
      </li>)}</ul>
    </section>}
  </div>;
}

function Pending({ company, onChange }: { company: string; onChange: (value: Change) => void }) {
  const { t } = useI18n();
  const { owner } = useRights();
  const pages = usePages(company);
  const list = useQuery({
    queryKey: [...queryKey(company), 'pending', pages.cursor], refetchOnMount: 'always',
    queryFn: () => unwrap(boundV1().GET('/v1/companies/{company}/invitations', { params: { path: { company }, query: { cursor: pages.cursor } } })),
  });
  const cutoff = useDeadline(list.data?.data.map(invitation => invitation.expires_at) ?? []);
  if (list.error) return <Problem error={list.error} retry={() => void list.refetch()} />;
  if (!list.data) return <Loading />;
  const pending = list.data.data.filter(invitation => Date.parse(invitation.expires_at) > cutoff);
  return <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching}>
    <ul className="access-list">{pending.map(invitation => <li className="access-row" key={invitation.id}>
      <div>
        <strong>{invitation.email}</strong>
        <p><TermStamp value={invitation.expires_at} kind="join" /></p>
        <GrantLabel grant={invitation} />
      </div>
      {(owner || !privileged(invitation.role)) && <Button size="sm" variant="outline" onClick={() => onChange({ action: 'withdraw', invitation })}>
        {t('access.withdraw')}<span className="sr-only"> {invitation.email}</span>
      </Button>}
    </li>)}</ul>
    {!pending.length && !list.data.has_more && pages.index === 1 && <p>{t('access.noPending')}</p>}
    <Pager pages={pages} next={list.data.next_cursor} />
  </div>;
}

const labels = {
  'member.joined': 'access.events.member_joined', 'member.updated': 'access.events.member_updated', 'member.removed': 'access.events.member_removed',
  'invitation.created': 'access.events.invitation_created', 'invitation.revoked': 'access.events.invitation_revoked', 'invitation.declined': 'access.events.invitation_declined',
  'api_key.created': 'access.events.api_key_created', 'api_key.rolled': 'access.events.api_key_rolled', 'api_key.revoked': 'access.events.api_key_revoked',
} as const satisfies Record<Entry['type'], MessageKey>;

function History({ company }: { company: string }) {
  const { t } = useI18n();
  const pages = usePages(company);
  const entries = useQuery({
    queryKey: [...queryKey(company), 'history', pages.cursor], refetchOnMount: 'always',
    queryFn: () => unwrap(boundV1().GET('/v1/companies/{company}/access_events', { params: { path: { company }, query: { cursor: pages.cursor } } })),
  });
  if (entries.error) return <Problem error={entries.error} retry={() => void entries.refetch()} />;
  if (!entries.data) return <Loading />;
  return <div ref={pages.top} tabIndex={-1} aria-busy={entries.isFetching}>
    <p className="field-hint">{t('access.historyHint')}</p>
    <ol>{entries.data.data.map(entry => {
      const item = entry.data.object;
      return <li key={entry.id} className="access-row">
        <div><strong>{labels[entry.type] ? t(labels[entry.type]) : entry.type}</strong>
          <p>{t('access.target')} · <code>{item.id}</code></p>
          <p className="field-hint">{t('access.actor')} · <code>{entry.actor.type === 'user' ? entry.actor.subject : entry.actor.key}</code></p>
          {item.previous_access_expires_at && <TermStamp value={item.previous_access_expires_at} kind="previous" />}
          {item.role && <GrantLabel grant={{ role: item.role, scopes: item.scopes, access_expires_at: item.access_expires_at }} />}
        </div>
        <Time value={entry.created} />
      </li>;
    })}</ol>
    {!entries.data.data.length && !entries.data.has_more && pages.index === 1 && <p>{t('access.noHistory')}</p>}
    <Pager pages={pages} next={entries.data.next_cursor} />
  </div>;
}

function TeamDialog({ company, change, close, done }: {
  company: Membership; change: Change; close: () => void; done: (key: MessageKey) => void;
}) {
  const { t, locale } = useI18n();
  const { owner } = useRights();
  const member = 'member' in change ? change.member : undefined;
  const [role, setRole] = useState<Role>(member?.role ?? 'member');
  const [scopes, setScopes] = useState<EmployeeScope[]>(() => member?.scopes ?? [...(member?.role === 'member'
    ? EMPLOYEE_SCOPES.filter(scope => !['customers:read', 'products:read', 'invoices:read', 'events:read'].includes(scope)) : DRAFT_SCOPES)]);
  const duration = useTerm(privileged(role), member?.access_expires_at);
  const [email, setEmail] = useState('');
  const [notify, setNotify] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [trigger] = useState(() => document.activeElement);
  const revoke = change.action === 'remove' || change.action === 'withdraw';
  const display = change.action === 'withdraw' ? change.invitation.email : member?.email ?? member?.subject;
  const title = t(`access.${change.action}`);
  const needsConfirmation = !revoke && privileged(role) && member?.role !== role;
  const noGrants = !revoke && role === 'member' && !scopes.length;
  const refused = busy || noGrants || (!revoke && duration.decision.refused) || (needsConfirmation && !confirm) || (change.action === 'invite' && !email.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (refused) return;
    setBusy(true); setError(undefined);
    const path = { company: company.id };
    const grant = role === 'member' ? { scopes } : {};
    const end = duration.decision.end;
    const api = boundV1();
    try {
      if (change.action === 'invite') {
        if (role === 'owner') return;
        const result = await unwrap(api.POST('/v1/companies/{company}/invitations', {
          params: { path }, body: { email: email.trim(), role, ...grant, send_email: notify, locale,
            ...(end ? { access_expires_at: end } : {}) },
        }));
        done(`access.${result.delivery}`);
      } else if (change.action === 'withdraw') {
        await unwrap(api.DELETE('/v1/companies/{company}/invitations/{invitation}', { params: { path: { ...path, invitation: change.invitation.id } } }));
        done('access.withdrawn');
      } else {
        const params = { path: { ...path, subject: change.member.subject }, header: ifMatch(change.member.version) };
        if (change.action === 'remove') {
          await unwrap(api.DELETE('/v1/companies/{company}/members/{subject}', { params }));
          done('access.removed');
        } else {
          await unwrap(api.PATCH('/v1/companies/{company}/members/{subject}', { params, body: { role, ...grant,
            ...(duration.term.kind === 'keep' || (!end && !member?.access_expires_at) ? {} : { access_expires_at: end ?? null }) } }));
          done('access.updated');
        }
      }
    } catch (failure) { setError(failure as Error); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="access-dialog" showCloseButton={!busy} onCloseAutoFocus={event => {
      if (trigger instanceof HTMLElement && trigger.isConnected) { event.preventDefault(); trigger.focus(); }
    }}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{company.display_name}{display && <> · {display}</>}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)}>
        <fieldset disabled={busy}>
          {revoke ? <p>{t(change.action === 'withdraw' ? 'access.withdrawHint' : 'access.removeHint', { name: display! })}</p> : <>
            {change.action === 'invite' && <TextField label={t('access.email')} value={email} onChange={event => setEmail(event.target.value)} type="email" autoComplete="off" required maxLength={254} />}
            <div className="text-field">
              <label htmlFor="access-role">{t('access.role')}</label>
              <NativeSelect id="access-role" value={role} onChange={event => { setRole(event.target.value as Role); setConfirm(false);
                duration.setTerm(current => ({ ...current, confirmed: false })); }}>
                {roles.filter(item => (!privileged(item) || owner) && (item !== 'owner' || member)).map(item =>
                  <NativeSelectOption value={item} key={item}>{t(`access.roles.${item}`)}</NativeSelectOption>)}
              </NativeSelect>
              <p className="field-hint">{t(`access.help.${role}`)}</p>
            </div>
            {member?.role === 'member' && !member.scopes && <p className="field-warning">{t('access.legacy')}</p>}
            {role === 'member' && <ScopeEditor value={scopes} onChange={next => setScopes(next.filter((scope): scope is EmployeeScope => EMPLOYEE_SCOPES.some(item => item === scope)))} />}
            {noGrants && <p className="field-error" role="alert">{t('access.needGrant')}</p>}
            <TermField {...duration} />
            {!company.sandbox_only && <p className="field-hint">{t('access.both')}</p>}
            {change.action === 'invite' && <>
              <CheckField checked={notify} onChange={event => setNotify(event.target.checked)}>{t('access.sendMail')}</CheckField>
              <p className="field-hint">{t('access.inviteHelp')}</p>
            </>}
            {needsConfirmation && <CheckField checked={confirm} onChange={event => setConfirm(event.target.checked)}>
              {t('access.confirmRole', { role: t(`access.roles.${role}`) })}
            </CheckField>}
          </>}
        </fieldset>
        {error && <Problem error={error} />}
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" variant={revoke ? 'destructive' : 'default'} disabled={refused}>
            {busy && <LoaderCircle data-icon="inline-start" className="spin" aria-hidden="true" />}{change.action === 'edit' ? t('access.save') : title}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
