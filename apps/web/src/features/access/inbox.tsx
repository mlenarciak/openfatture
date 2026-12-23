import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Mail, RefreshCw } from 'lucide-react';
import { useI18n } from '@/i18n';
import { boundV1, unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { Button } from '@/components/ui/button';
import { useDeadline } from './access-clock';
import { GrantLabel, Problem, TermStamp } from './shared';
import './workspace.css';

type Entry = components['schemas']['InvitationInbox']['data'][number];
const queryKey = ['v1', 'inbox'] as const;

/** Use a verified session before a person has a company. Invitation IDs never travel in sign-in links. */
export function Inbox({ showEmpty = false }: { showEmpty?: boolean }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  const [notice, setNotice] = useState('');
  const inbox = useQuery({
    queryKey, queryFn: () => unwrap(boundV1().GET('/v1/me/invitations')),
    refetchOnWindowFocus: true, retry: false, refetchOnMount: 'always',
  });
  const cutoff = useDeadline(inbox.data?.data.map(entry => entry.invitation.expires_at) ?? []);
  const invitations = inbox.data?.data.filter(entry => Date.parse(entry.invitation.expires_at) > cutoff);
  async function respond({ invitation, display_name }: Entry, accept: boolean) {
    if (busy || (!accept && !window.confirm(t('access.declineConfirm', { name: display_name })))) return;
    setBusy(true); setFailure(undefined); setNotice('');
    const params = { path: { invitation: invitation.id } };
    try {
      if (accept) {
        await unwrap(boundV1().POST('/v1/me/invitations/{invitation}/accept', { params }));
        setNotice(t('access.accepted'));
      } else {
        await unwrap(boundV1().POST('/v1/me/invitations/{invitation}/decline', { params }));
        setNotice(t('access.declined'));
      }
      void cache.invalidateQueries({ queryKey });
      if (accept) {
        await cache.invalidateQueries({ queryKey: ['v1', 'me'] }, { throwOnError: true });
        await navigate({ to: '/', replace: true, state: { workspaceCompany: invitation.company } });
      }
    } catch (error) {
      setFailure(error as Error);
      void inbox.refetch();
    } finally { setBusy(false); }
  }
  if (!showEmpty && !invitations?.length && !notice && !failure && !inbox.error) return null;
  return <section className="invite-inbox" aria-labelledby="invite-title">
    <div className="page-heading">
      <h2 id="invite-title"><Mail size={18} aria-hidden="true" />{t('access.inbox')}</h2>
      <Button variant="ghost" size="sm" disabled={busy || inbox.isFetching} onClick={() => void inbox.refetch()}>
        <RefreshCw data-icon="inline-start" aria-hidden="true" />{t('access.refresh')}
      </Button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {failure && <Problem error={failure} />}
    {inbox.error ? <p className="field-hint">{t('access.inboxError')}</p>
      : showEmpty && inbox.isSuccess && !invitations?.length && <p className="field-hint">{t('access.empty')}</p>}
    {invitations?.map(entry => <div key={entry.invitation.id} className="access-row">
      <div>
        <strong>{entry.display_name}</strong>{entry.sandbox_only && <span> · {t('home.sandbox')}</span>}
        <p className="field-hint">{entry.invitation.email} · <TermStamp value={entry.invitation.expires_at} kind="join" /></p>
        <GrantLabel grant={entry.invitation} />
        <p className="field-hint">{t(`access.help.${entry.invitation.role}`)} {!entry.sandbox_only && t('access.both')}</p>
      </div>
      <div className="access-actions">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void respond(entry, false)}>{t('access.decline')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void respond(entry, true)}><Check data-icon="inline-start" aria-hidden="true" />{t('access.accept')}</Button>
      </div>
    </div>)}
  </section>;
}
