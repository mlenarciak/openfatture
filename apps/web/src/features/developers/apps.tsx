import { lazy, Suspense, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Plus } from 'lucide-react';
import { todayInRome } from '@openfatture/domain';
import type { OperationScope } from '@openfatture/domain/access';
import { boundV1, unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { CheckField, TextField } from '@/components/form-fields';
import { useI18n } from '@/i18n';
import { ScopeEditor } from '../access/scopes';
import { Header, Loading, Problem, Time } from '../access/shared';
import { ifMatch } from '../invoices/model';
import { Pager, usePages } from '../invoices/pagination';
import { ChangeDialog } from './dialog';
import { Copy } from './examples';
import type { Installation, Mode, Target } from './policy';

const UsageReview = lazy(() => import('./usage-review'));

type Form = { action: 'connect' } | { action: 'disconnect' | 'issue'; app: Installation };

export default function Apps({ target, live, back }: { target: Target; live: boolean; back: () => void }) {
  const { t, locale } = useI18n();
  const mode = live ? 'live' : 'test';
  const client = boundV1(target.company, mode);
  const pages = usePages(target.company + mode);
  const [dialog, setDialog] = useState<Form>();
  const [selection, select] = useState<Installation>();
  const [notice, setNotice] = useState<'connected' | 'disconnected'>();
  const [expanded, expand] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const cache = useQueryClient();
  const key = ['v1', target.company, mode, 'apps'];
  const list = useQuery({
    queryKey: [...key, pages.cursor],
    queryFn: () => unwrap(client.GET('/v1/app_installations', { params: { query: { cursor: pages.cursor, limit: 10 } } })),
    refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  function refresh() {
    void cache.invalidateQueries({ queryKey: key });
    void cache.invalidateQueries({ queryKey: ['v1', 'api_keys', 'company', target.company] });
    void cache.invalidateQueries({ queryKey: ['v1', target.company, mode, 'hooks'] });
  }
  const done = (event: 'connected' | 'disconnected') => {
    refresh();
    if (event === 'connected') pages.reset();
    setNotice(event);
    setDialog(undefined);
  };
  return <div className="access-page dev-page">
    <Header title={t('apps.title')} description={t('apps.lead', { name: target.name })}>
      <div className="dev-line">
        <Button onClick={back} variant="outline"><ArrowLeft data-icon="inline-start" aria-hidden="true" />{t('apps.back')}</Button>
        {target.management && <Button onClick={() => setDialog({ action: 'connect' })}>
          <Plus data-icon="inline-start" aria-hidden="true" />{t('apps.add')}
        </Button>}
      </div>
    </Header>
    {notice && <p role="status" className="access-notice">{t(`apps.${notice}`)}</p>}
    <div className="dev-layout">
      <section ref={pages.top} tabIndex={-1} aria-labelledby="app-list" className="dev-registry">
        <div className="dev-line"><h2 id="app-list">{t('apps.list')}</h2><Badge variant="outline">{t(`developers.${mode}`)}</Badge></div>
        <p className="field-hint">{t('apps.pendingLink')}</p>
        {list.isPending ? <Loading /> : list.error ? <Problem error={list.error} retry={refresh} /> : <>
          {!list.data.data.length && !list.data.has_more && pages.index === 1 && <p className="dev-empty">{t('apps.none')}</p>}
          <ul className="dev-list">{list.data.data.map(app => <li key={app.id}>
            <article className="dev-key">
              <div className="dev-line"><h3>{app.name}</h3>
                <Badge variant={app.status === 'active' ? 'outline' : 'secondary'}>{t(`developers.status.${app.status}`)}</Badge>
              </div>
              <p>{app.publisher} · <code>{app.reference}</code></p>
              <div className="dev-line"><code>{app.id}</code><Copy value={app.id} label={t('apps.grant')} /></div>
              <div className="dev-line">{app.scopes.map(item => <code key={item}>{item}</code>)}</div>
              <dl className="dev-dates">
                <div><dt>{t('developers.created')}</dt><dd><Time value={app.created} /></dd></div>
                <div><dt>{t('developers.by')}</dt><dd><code>{app.created_by}</code></dd></div>
                <div><dt>{t('developers.expires')}</dt><dd>{app.expires_at ? <Time value={app.expires_at} /> : t('developers.never')}</dd></div>
                {app.revoked_at && <div><dt>{t('developers.revokedAt')}</dt><dd><Time value={app.revoked_at} /> · {app.revoked_by}</dd></div>}
              </dl>
              <div className="dev-line">
                {target.management && app.status === 'active' && <Button size="sm" onClick={() => setDialog({ action: 'issue', app })}>
                  {t('apps.keys')}<span className="sr-only"> · {app.name}</span>
                </Button>}
                <Button size="sm" variant="outline" aria-expanded={expanded === app.id} onClick={() => expand(expanded === app.id ? undefined : app.id)}>
                  {t('developers.keys')}<span className="sr-only"> · {app.name}</span>
                </Button>
                <Button size="sm" variant="outline" onClick={() => { select(app); panel.current?.focus(); }}>
                  {t('apps.openUsage')}<span className="sr-only"> · {app.name}</span>
                </Button>
                {target.management && app.status === 'active' && <Button variant="ghost" size="sm" className="dev-danger"
                  onClick={() => setDialog({ action: 'disconnect', app })}>{t('apps.disconnect')}<span className="sr-only"> · {app.name}</span></Button>}
              </div>
              {expanded === app.id && <LinkedKeys app={app} />}
            </article>
          </li>)}</ul>
          <Pager pages={pages} next={list.data.next_cursor} />
        </>}
        <div className="dev-docs"><a href={`/docs/${locale}/api/apps/`}>{t('apps.docs')}<ArrowUpRight aria-hidden="true" size={16} /></a></div>
      </section>
      <div tabIndex={-1} ref={panel}><Usage company={target.company} mode={mode} app={selection} clear={() => select(undefined)} /></div>
    </div>
    {dialog?.action === 'issue' ? <ChangeDialog change={{ action: 'create' }} target={{ ...target, installation: dialog.app }}
      close={() => setDialog(undefined)} changed={refresh} /> :
      dialog && <GrantDialog app={dialog.action === 'disconnect' ? dialog.app : undefined}
        target={target} mode={mode} close={() => setDialog(undefined)} done={done} />}
  </div>;
}

function LinkedKeys({ app }: { app: Installation }) {
  const { t } = useI18n();
  const pages = usePages(app.id);
  const keys = useQuery({
    queryKey: ['v1', 'api_keys', 'company', app.company, 'linked', app.id, pages.cursor],
    queryFn: () => unwrap(boundV1(app.company).GET('/v1/api_keys', { params: { query: {
      owner: 'company', installation: app.id, cursor: pages.cursor, limit: 10,
    } } })),
    refetchOnWindowFocus: 'always',
  });
  return <div className="dev-metadata" tabIndex={-1} ref={pages.top}>
    <h3>{t('developers.keys')}</h3>
    {keys.isPending ? <Loading /> : keys.error ? <Problem error={keys.error} /> : <>
      {!keys.data.data.length && !keys.data.has_more && pages.index === 1 && <p>{t('developers.empty')}</p>}
      {keys.data.data.map(item => <p key={item.id}>{item.name} · <code>•••• {item.last4}</code> · {t(`developers.status.${item.status}`)}</p>)}
      <Pager pages={pages} next={keys.data.next_cursor} />
    </>}
  </div>;
}

function Usage({ company, mode, app, clear }: { company: string; mode: Mode; app: Installation | undefined; clear: () => void }) {
  const { t } = useI18n();
  const [period, choose] = useState(() => todayInRome().slice(0, 7));
  const pages = usePages(period + (app?.id ?? ''));
  const report = useQuery({
    queryKey: ['v1', company, mode, 'usage', period, app?.id, pages.cursor],
    enabled: /^\d{4}-\d\d$/.test(period),
    queryFn: () => unwrap(boundV1(company, mode).GET('/v1/usage', { params: { query: {
      period, installation: app?.id, cursor: pages.cursor, limit: 12,
    } } })),
    refetchOnWindowFocus: 'always',
  });
  return <section className="dev-sidebar" aria-labelledby="usage-heading" tabIndex={-1} ref={pages.top}>
    <h2 id="usage-heading">{t('apps.usage')}</h2>
    <p className="field-hint">{t('apps.measure')}</p>
    <TextField type="month" label={t('apps.period')} value={period} required onChange={event => choose(event.target.value)} />
    {app && <div className="dev-line"><strong>{app.name}</strong><Button size="sm" variant="outline" onClick={clear}>{t('apps.all')}</Button></div>}
    {/^\d{4}-(0[1-9]|1[0-2])$/.test(period) && <Suspense fallback={<Loading />}>
      <UsageReview key={[company, mode, period, app?.id].join('/')}
        filter={{ company, livemode: mode === 'live', period, installation: app?.id ?? null }} />
    </Suspense>}
    {!period ? null : report.isPending ? <Loading /> : report.error ? <Problem error={report.error} /> : <>
      <strong>{t('apps.pageUnits', { units: report.data.page_units })}</strong>
      {!report.data.data.length && <p>{t('apps.noUsage')}</p>}
      <ul className="dev-list">{report.data.data.map(item => <li key={item.resource} className="dev-key">
        <div className="dev-row"><span>{t(`apps.${item.kind}`)}</span><Badge variant="outline">{item.units}</Badge></div>
        <Time value={item.created} /><code>{item.resource}</code>
        <span>{item.installation ? <code>{item.installation}</code> : t('apps.direct')}</span>
        {item.key && <code>{item.key}</code>}
      </li>)}</ul>
      <Pager pages={pages} next={report.data.next_cursor} />
    </>}
  </section>;
}

function GrantDialog({ app, target, mode, close, done }: {
  app: Installation | undefined; target: Target; mode: Mode; close: () => void; done: (value: 'connected' | 'disconnected') => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState('');
  const [publisher, setPublisher] = useState('');
  const [reference, setReference] = useState<string>(() => crypto.randomUUID());
  const [days, setDays] = useState('90');
  const [start] = useState(Date.now);
  const [scopes, setScopes] = useState<OperationScope[]>(['invoices:read']);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const ready = !!app || (!!name.trim() && !!publisher.trim() && !!reference && scopes.length > 0 && accepted);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(undefined);
    try {
      const client = boundV1(target.company, mode);
      if (app) {
        await unwrap(client.DELETE('/v1/app_installations/{id}', { params: { path: { id: app.id }, header: ifMatch(app.version) } }));
        done('disconnected');
      } else {
        const expires_at = days === 'never' ? null : new Date(start + Number(days) * 86_400_000).toISOString();
        await unwrap(client.POST('/v1/app_installations', { body: {
          name, publisher, reference, expires_at, scopes: scopes.filter(value => value !== 'company:write'),
        } }));
        done('connected');
      }
    } catch (failure) { setError(failure); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="access-dialog dev-dialog" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{app ? t('apps.stop', { name: app.name }) : t('apps.add')}</DialogTitle>
        <DialogDescription>{app ? t('apps.warning') : t('apps.intro')}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)}>
        <fieldset disabled={busy}>
          {app ? <>
            <p>{target.name} · {t(`developers.${mode}`)}</p><p>{app.publisher} · <code>{app.reference}</code></p>
            <LinkedKeys app={app} />
          </> : <>
            <div className="dev-fields">
              <TextField required autoComplete="off" maxLength={80} label={t('apps.name')} value={name}
                onChange={event => { setName(event.target.value); setAccepted(false); }} />
              <TextField required autoComplete="off" maxLength={80} label={t('apps.vendor')} value={publisher}
                onChange={event => { setPublisher(event.target.value); setAccepted(false); }} />
            </div>
            <TextField required autoComplete="off" maxLength={64} pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{0,63}" label={t('apps.reference')} value={reference}
              onChange={event => { setReference(event.target.value); setAccepted(false); }} />
            <div className="text-field">
              <label htmlFor={id}>{t('developers.expires')}</label>
              <NativeSelect id={id} value={days} onChange={event => { setDays(event.target.value); setAccepted(false); }}>
                {(['30', '90', '365'] as const).map(value => <NativeSelectOption key={value} value={value}>{t('developers.days', { count: value })}</NativeSelectOption>)}
                <NativeSelectOption value="never">{t('developers.never')}</NativeSelectOption>
              </NativeSelect>
            </div>
            <ScopeEditor value={scopes} onChange={next => { setScopes(next); setAccepted(false); }} codes webhookAccess />
            {!scopes.length && <p role="status">{t('apps.emptyScope')}</p>}
            {mode === 'live' && <p className="field-warning">{t('developers.liveHint')}</p>}
            <CheckField checked={accepted} onChange={event => setAccepted(event.target.checked)}>
              {t('apps.verify', { name: target.name, mode: t(`developers.${mode}`) })}
            </CheckField>
          </>}
          {!!error && <Problem error={error} />}
        </fieldset>
        <DialogFooter>
          <Button type="button" disabled={busy} onClick={close} variant="outline">{t('apps.dismiss')}</Button>
          <Button type="submit" disabled={!ready || busy} variant={app ? 'destructive' : 'default'}>{t(app ? 'apps.disconnect' : 'apps.save')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
