import './developers.css';
import { lazy, Suspense, useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, KeyRound, Plus, RefreshCw } from 'lucide-react';
import { boundV1, unwrap } from '@/api/v1-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useRights, type Me, type Membership } from '../access/rights';
import { Header, Loading, Problem, Time } from '../access/shared';
import { Pager, usePages } from '../invoices/pagination';
import { ChangeDialog } from './dialog';
import { Copy, Grants, Identity, ModeLabel, Quickstart } from './examples';
import type { Change, Key, Owner, Target } from './policy';

const Starter = lazy(() => import('./starter'));
const Apps = lazy(() => import('./apps'));
const RequestLogs = lazy(() => import('./request-logs'));
const Webhooks = lazy(() => import('./webhooks'));

export function Developers({ me, company, live = false }: { me: Me; company: Membership; live?: boolean }) {
  const { t } = useI18n();
  const rights = useRights();
  const account = me.memberships?.accounts.find(row => row.id === company.account);
  const [selected, setSelected] = useState<Owner>('company');
  const [view, setView] = useState<'apps' | 'hooks' | 'logs'>();
  const whole = selected === 'account' && account;
  const target: Target = {
    company: company.id, owner: whole ? 'account' : 'company', id: whole ? account.id : company.id,
    name: whole ? account.name : company.display_name, sandbox: !whole && company.sandbox_only,
    management: !whole && rights.owner,
  };
  const back = () => setView(undefined);
  if (!whole && view) return <Suspense fallback={<Loading />}>
    {view === 'apps' && <Apps key={company.id + live} target={target} live={live} back={back} />}
    {view === 'hooks' && <Webhooks key={company.id + live} company={company} live={live} back={back}
      subject={rights.owner && me.credential.type === 'session' ? me.user?.subject : undefined} />}
    {view === 'logs' && <RequestLogs key={company.id + live} company={company} live={live} back={back} />}
  </Suspense>;
  return <Registry key={target.id} target={target} open={setView}>
    {account && <div className="access-tabs" role="group" aria-label={t('developers.owner')}>
      {(['company', 'account'] as const).map(item =>
        <Button key={item} variant="ghost" aria-pressed={selected === item} onClick={() => setSelected(item)}>{t(`developers.${item}`)}</Button>)}
    </div>}
  </Registry>;
}

function Registry({ target, children, open }: { target: Target; open: (view: 'apps' | 'hooks' | 'logs') => void; children: React.ReactNode }) {
  const { t, locale } = useI18n();
  const { name, company, owner } = target;
  const [change, setChange] = useState<Change>();
  const routed = useLocation({ select: item => item.state.firstSale === true && item.state.workspaceCompany === company });
  const [starterOpen, setStarterOpen] = useState(routed && target.sandbox && owner === 'company');
  const [loadStarter, setLoadStarter] = useState(starterOpen);
  const [revoked, setRevoked] = useState(false);
  const cache = useQueryClient();
  const pages = usePages(target.id);
  const queryKey = ['v1', 'api_keys', owner, target.id];
  const keys = useQuery({
    queryKey: [...queryKey, pages.cursor],
    queryFn: () => unwrap(boundV1(company).GET('/v1/api_keys', {
      params: { query: { owner, cursor: pages.cursor, limit: 12 } },
    })),
    refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  const start = (next: Change) => { setChange(next); setRevoked(false); };
  function refresh() {
    void cache.invalidateQueries({ queryKey });
    void cache.invalidateQueries({ queryKey: ['v1', company, 'team', 'history'] });
  }
  return <div className="access-page dev-page">
    <Header title={t('developers.title')} description={t('developers.lead', { name })}>
      <div className="dev-line">
        {owner === 'company' && <Button variant="outline" onClick={() => open('apps')}>{t('apps.title')}</Button>}
        {owner === 'company' && <Button variant="outline" onClick={() => open('hooks')}>{t('hooks.title')}</Button>}
        {owner === 'company' && <Button variant="outline" onClick={() => open('logs')}>{t('traces.title')}</Button>}
        <Button onClick={() => start({ action: 'create' })}><Plus data-icon="inline-start" aria-hidden="true" />{t('developers.create')}</Button>
      </div>
    </Header>
    {children}
    {owner === 'company' && target.sandbox &&
      <details className="dev-starter" open={starterOpen} onToggle={event => {
        setStarterOpen(event.currentTarget.open);
        if (event.currentTarget.open) setLoadStarter(true);
      }}>
        <summary>{t('starter.title')}</summary>
        {loadStarter && <Suspense fallback={<Loading />}>
          <Starter company={company} create={() => start({ action: 'create', starter: true })} />
        </Suspense>}
      </details>}
    <div className="dev-layout">
      <section className="dev-registry" aria-labelledby="dev-keys" ref={pages.top} tabIndex={-1}>
        <div className="dev-row">
          <h2 id="dev-keys">{t('developers.keys')}</h2>
          <Button size="sm" variant="outline" disabled={keys.isFetching} onClick={refresh}>
            <RefreshCw data-icon="inline-start" aria-hidden="true" />{t('access.refresh')}
          </Button>
        </div>
        {owner === 'account' && <p className="access-notice">{t('developers.accountHint', { name })}</p>}
        <Identity target={target} />
        {revoked && <p role="status" className="access-notice">{t('developers.revoked')}</p>}
        {keys.isPending ? <Loading /> : keys.error ? <Problem error={keys.error} retry={refresh} /> : <>
          {!keys.data.data.length && !keys.data.has_more && pages.index === 1 && <div className="dev-empty">
            <KeyRound size={26} aria-hidden="true" />
            <h3>{t('developers.empty')}</h3>
            <p>{t('developers.emptyHint')}</p>
          </div>}
          <ul className="dev-list">{keys.data.data.map(item => <li key={item.id}>
            <Credential item={item} target={target} start={start} />
          </li>)}</ul>
          <Pager pages={pages} next={keys.data.next_cursor} />
        </>}
      </section>
      <aside className="dev-sidebar" aria-label={t('developers.request')}>
        <Quickstart target={target} />
        <div className="dev-docs">{(['keys', 'quickstart', 'reference'] as const).map(path =>
          <a key={path} href={`/docs/${locale}/api/${path}/`}>
            {t(path === 'keys' ? 'developers.docs' : `developers.${path}`)}<ArrowUpRight size={16} aria-hidden="true" />
          </a>)}
          <a href={`/docs/${locale}/api/preservation-integrations/`}>
            {t('preservation.integrations')}<ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </div>
      </aside>
    </div>
    {change && <ChangeDialog change={change} target={target} close={() => setChange(undefined)}
      changed={() => {
        if (change.action === 'create') pages.reset();
        if (change.action === 'revoke') setRevoked(true);
        refresh();
      }} />}
  </div>;
}

function Credential({ item, start, target }: { item: Key; start: (next: Change) => void; target: Target }) {
  const { t } = useI18n();
  const active = item.status === 'active';
  const allowed = item.kind !== 'management' || target.management;
  return <article className="dev-key">
    <div className="dev-row">
      <div className="dev-line">
        <h3>{item.name}</h3>
        <ModeLabel policy={item} />
        <Badge variant={active ? 'outline' : 'secondary'}>{t(`developers.status.${item.status}`)}</Badge>
      </div>
      <code className="dev-suffix">•••• {item.last4}</code>
    </div>
    <div className="dev-row">
      <dl className="dev-dates">
        <div><dt>{t('developers.lastUse')}</dt><dd>{item.last_used_at ? <Time value={item.last_used_at} /> : t('developers.unused')}</dd></div>
        <div><dt>{t('developers.expires')}</dt><dd>{item.expires_at ? <Time value={item.expires_at} /> : t('developers.never')}</dd></div>
      </dl>
      {allowed && item.status !== 'revoked' && <div className="access-actions">
        {active && (!item.installation || target.management) && <Button size="sm" variant="outline" onClick={() => start({ action: 'rotate', item })}>{t('developers.rotate')}<span className="sr-only"> · {item.name}</span></Button>}
        <Button size="sm" variant="ghost" className="dev-danger" onClick={() => start({ action: 'revoke', item })}>{t('developers.revoke')}<span className="sr-only"> · {item.name}</span></Button>
      </div>}
    </div>
    {active && item.previous_expires_at && Date.parse(item.previous_expires_at) > Date.now() &&
      <p className="field-warning">{t('developers.previous')} <Time value={item.previous_expires_at} /></p>}
    {item.status === 'disabled' && <p className="field-hint">{t('developers.inactive')}</p>}
    {!allowed && active && <p className="field-hint">{t('developers.ownerOnly')}</p>}
    <details>
      <summary>{t('developers.details')}<span className="sr-only"> · {item.name}</span></summary>
      <div className="dev-metadata">
        <div className="dev-line">{t('developers.keyId')} <code>{item.id}</code>
          <Copy value={item.id} label={t('developers.keyId')} />
        </div>
        {item.installation && <div>{t('apps.grant')} <code>{item.installation}</code></div>}
        <Grants policy={item} />
        <dl className="dev-dates">
          <div><dt>{t('developers.created')}</dt><dd><Time value={item.created} /></dd></div>
          <div><dt>{t('developers.by')}</dt><dd><code>{item.created_by.id}</code></dd></div>
          {item.parent_key && <div><dt>{t('developers.parent')}</dt><dd><code>{item.parent_key}</code></dd></div>}
          {item.rolled_at && <div><dt>{t('developers.rolled')}</dt><dd><Time value={item.rolled_at} /></dd></div>}
          {item.revoked_at && <div><dt>{t('developers.revokedAt')}</dt><dd><Time value={item.revoked_at} /></dd></div>}
        </dl>
      </div>
    </details>
  </article>;
}
