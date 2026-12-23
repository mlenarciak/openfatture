import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Plus, RefreshCw } from 'lucide-react';
import { isPublicDemo } from '@/auth';
import { boundV1, unwrap } from '@/api/v1-client';
import { LocalizedError, useI18n } from '@/i18n';
import { TextField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { euro } from '../invoices/money';
import { directKeys, keys } from '../invoices/model';
import { rightsFor, type Membership, type Me } from './rights';
import { Header, TermStamp } from './shared';
import { Inbox } from './inbox';
import ReviewQueue from './review-queue';
import { pendingKey, surface } from './review-queue-model';

const pageSize = 8;

/** At most one page of summary requests. Each is bound to the same company as its cache key even
 * across a navigation, a language switch or a late retry. The global workspace selection is untouched.
 */
function Figures({ company, live }: { company: Membership; live: boolean }) {
  const { t, locale } = useI18n();
  const activated = company.live_status === 'active' && !company.sandbox_only;
  const enabled = rightsFor(company).invoices && live === activated;
  const summary = useQuery({
    queryKey: [...(live ? directKeys : keys).lists(company.id), 'summary'], enabled, retry: false, refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const year = await unwrap(boundV1(company.id, live ? 'live' : 'test').GET('/v1/invoices/summary', { signal }));
      if (year.livemode !== live) throw new LocalizedError('personalReview.mismatch');
      return year;
    },
  });
  if (live !== activated) return <p className="studio-note">{t(activated ? 'direct.title' : 'direct.inactive')}</p>;
  if (!enabled) return <p className="studio-note">{t('access.noInvoices')}</p>;
  if (summary.error) return <div className="studio-note" role="alert">{t('common.loadFailed')} <Button variant="outline" size="sm" onClick={() => void summary.refetch()}>{t('common.retry')}</Button></div>;
  if (!summary.data) return <p className="studio-note" role="status">{t('invoices.loading')}</p>;
  const year = summary.data;
  const count = (status: string) => year.by_status.find(entry => entry.status === status)?.count ?? 0;
  const attention = count('rejected') + count('transmission_failed');
  return <dl className="studio-figures">
    <div><dt>{t('home.drafts')}</dt><dd>{count('draft')}</dd></div>
    <div data-attention={!!attention}><dt>{t('home.attention')}</dt><dd>{attention}</dd></div>
    <div><dt>{t('home.numbered')}</dt><dd>{year.count}</dd></div>
    <div><dt>{t('home.amount')} · {year.year}</dt><dd className="money">{euro(year.document_total, locale)}</dd></div>
    {!year.complete && <div className="field-warning"><dt>{t('home.partial')}</dt><dd /></div>}
  </dl>;
}

export function Studio({ me, live = false, selected }: { me: Me; live?: boolean; selected?: string }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(0);
  const companies = me.memberships?.companies ?? [];
  const subject = me.credential.type === 'session' && !isPublicDemo() ? me.user?.subject : undefined;
  function figures(company: Membership) {
    const canReview = surface(company, live, subject);
    const regular = <Figures company={company} live={live} />;
    if (!subject || !canReview) return live && !company.sandbox_only && company.live_status === 'active' ?
      <p className="studio-note">{t('access.noInvoices')}</p> : regular;
    return <ReviewQueue live={live} company={company} subject={subject} confirm={selected !== company.id}>
      {regular}
    </ReviewQueue>;
  }
  function destination(company: Membership) {
    if (!live || selected === company.id || company.role === 'owner') return '/';
    const allowed = surface(company, true, subject);
    return allowed?.sales ? '/reale/fatture' : allowed?.purchases ? '/reale/ricevute' : '/';
  }
  const roles = [...new Set(companies.map(company => company.role))];
  const needle = query.trim().toLocaleLowerCase(locale);
  const matches = companies.filter(item => (!role || item.role === role)
    && (item.display_name + ' ' + item.id).toLocaleLowerCase(locale).includes(needle))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, locale, { numeric: true }) || a.id.localeCompare(b.id));
  const index = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const visible = matches.slice(index * pageSize, (index + 1) * pageSize);
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    try {
      await cache.invalidateQueries({ queryKey: ['v1', 'me'] });
      await Promise.all(visible.flatMap(item => [
        cache.invalidateQueries({ queryKey: pendingKey(item.id, live) }),
        cache.invalidateQueries({ queryKey: [...(live ? directKeys : keys).lists(item.id), 'summary'] }),
      ]));
    } finally { setBusy(false); }
  }
  return <div className="access-page">
    <Header title={t('access.studio')} description={t(live ? 'direct.studio' : 'access.studioLead')}>
      <Button asChild><Link to="/onboarding/$step" params={{ step: 'start' }}><Plus data-icon="inline-start" aria-hidden="true" />{t('home.add')}</Link></Button>
    </Header>
    <section className="studio" aria-label={t('access.studio')}>
      <div className="studio-filters">
        <TextField type="search" autoComplete="off" label={t('access.search')} value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} />
        <div className="text-field">
          <label htmlFor="studio-role">{t('access.yourRole')}</label>
          <NativeSelect id="studio-role" value={role} onChange={event => { setRole(event.target.value); setPage(0); }}>
            <NativeSelectOption value="">{t('access.allRoles')}</NativeSelectOption>
            {roles.map(item => <NativeSelectOption key={item} value={item}>{t(`access.roles.${item}`)}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void refresh()}><RefreshCw data-icon="inline-start" aria-hidden="true" />{t('access.refresh')}</Button>
      </div>
      <p className="field-hint" role="status">{matches.length ? t('access.found', { count: matches.length }) : t('access.noneFound')}</p>
      {!!visible.length && <div className="studio-row studio-labels" aria-hidden="true">
        <span>{t('access.business')}</span>
        <div className="studio-figures">
          <span>{t('home.drafts')}</span><span>{t('access.attention')}</span>
          <span>{t('home.numbered')}</span><span>{t('access.totalYear')}</span>
        </div>
        <span>{t('access.open')}</span>
      </div>}
      <ul className="studio-list">{visible.map(company => <li key={company.id} className="studio-row">
        <div className="studio-name">
          <span className="company-initial" aria-hidden="true">{Array.from(company.display_name.trim())[0]}</span>
          <div><h2>{company.display_name}</h2>
          <div className="grant-label"><Badge variant={company.role === 'accountant' ? 'default' : 'secondary'}>{t(`access.roles.${company.role}`)}</Badge>
            {company.sandbox_only && <Badge variant="outline">{t('home.sandbox')}</Badge>}
            <code title={company.id}>…{company.id.slice(-6)}</code>
          </div>
          {company.access_expires_at && <TermStamp value={company.access_expires_at} />}
          </div>
        </div>
        {figures(company)}
        <Button asChild variant="outline" size="sm"><Link
          to={destination(company)}
          state={{ workspaceCompany: company.id }}>
          {t('access.open')}<span className="sr-only"> {company.display_name}</span><ArrowUpRight data-icon="inline-end" aria-hidden="true" />
        </Link></Button>
      </li>)}</ul>
      {matches.length > pageSize && <div className="list-pages">
        <Button size="sm" variant="outline" disabled={!index} onClick={() => setPage(index - 1)}>{t('workspace.prev')}</Button>
        <span role="status">{t('workspace.page', { number: index + 1 })}</span>
        <Button size="sm" variant="outline" disabled={(index + 1) * pageSize >= matches.length} onClick={() => setPage(index + 1)}>{t('workspace.next')}</Button>
      </div>}
      <p className="field-hint">{t('home.basis')}</p>
    </section>
    <Inbox showEmpty />
  </div>;
}
