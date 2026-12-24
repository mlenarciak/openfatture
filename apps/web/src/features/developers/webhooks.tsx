import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Plus, RefreshCw, Webhook } from 'lucide-react';
import { WEBHOOK_TOPICS } from '@openfatture/domain/access';
import { boundV1, unwrap, V1ProblemError, type V1Client } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { CheckField, TextField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n';
import type { Membership } from '../access/rights';
import { Header, Loading, Problem, Time } from '../access/shared';
import { ifMatch } from '../invoices/model';
import { Pager, usePages } from '../invoices/pagination';
import { Copy } from './examples';
import { WebhookNotifications } from './webhook-notifications';

type Endpoint = components['schemas']['WebhookEndpoint'];
type Delivery = components['schemas']['WebhookDelivery'];
type Signing = components['schemas']['WebhookSigningKey'];
type Topic = Endpoint['enabled_events'][number];
type Change = { action: 'create' } | { action: 'edit' | 'pause' | 'resume' | 'rotate' | 'test' | 'remove'; item: Endpoint }
  | { action: 'replay'; item: Endpoint; delivery: Delivery };
type Start = (change: Change) => void;

export default function Webhooks({ company, live, back, subject }: { company: Membership; live: boolean; back: () => void; subject?: string }) {
  const { t, locale } = useI18n();
  const mode = live ? 'live' : 'test';
  const client = boundV1(company.id, mode);
  const [change, setChange] = useState<Change>();
  const [log, setLog] = useState<Endpoint>();
  const [waiting, setWaiting] = useState<string>();
  const cache = useQueryClient();
  const key = ['v1', company.id, mode, 'hooks'];
  const list = useQuery({
    queryKey: [...key, 'endpoints'],
    queryFn: () => unwrap(client.GET('/v1/webhook_endpoints', { params: { query: { limit: 16 } } })),
    refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  const current = list.data?.data.find(row => row.id === log?.id);
  function refresh() {
    void cache.invalidateQueries({ queryKey: key });
    void cache.invalidateQueries({ queryKey: ['v1', company.id, 'team', 'history'] });
  }
  function show(next?: Endpoint) { setLog(next); setWaiting(undefined); }
  return <div className="access-page dev-page">
    <Header title={t('hooks.title')} description={<>{company.display_name} · <Badge variant={live ? 'destructive' : 'secondary'}>{t(`developers.${mode}`)}</Badge></>}>
      <div className="dev-line">
        <Button variant="outline" onClick={log ? () => show() : back}><ArrowLeft aria-hidden="true" data-icon="inline-start" />{t(log ? 'hooks.destinations' : 'developers.keys')}</Button>
        {!log && <Button onClick={() => setChange({ action: 'create' })}><Plus aria-hidden="true" data-icon="inline-start" />{t('hooks.create')}</Button>}
      </div>
    </Header>
    {list.isPending ? <Loading /> : list.error ? <Problem error={list.error} retry={refresh} /> : <div className="dev-layout">
      {log ? <Log key={log.id + waiting} endpoint={current ?? log} active={!!current} start={setChange} api={client}
        queryKey={key} refresh={refresh} waiting={waiting} /> :
        <section className="dev-registry" aria-labelledby="hook-list">
          <div className="dev-row">
            <h2 id="hook-list">{t('hooks.destinations')}</h2>
            <Refresh busy={list.isFetching} refresh={refresh} />
          </div>
          {!list.data.data.length && <div className="dev-empty"><Webhook aria-hidden="true" />
            <h3>{t('hooks.empty')}</h3><p>{t('hooks.intro')}</p></div>}
          <ul className="dev-list">{list.data.data.map(item => <li key={item.id}>
            <article className="dev-key">
              <div className="dev-row"><h3>{item.description || item.url}</h3>
                <Badge variant={item.status === 'disabled' ? 'destructive' : 'secondary'}>{t(`hooks.${item.status}`)}</Badge>
              </div>
              {item.description && <code>{item.url}</code>}
              {item.installation && <div>{t('apps.grant')} · <code>{item.installation}</code></div>}
              {item.disabled_reason && <p className="field-warning">{t(`hooks.reason.${item.disabled_reason}`)}</p>}
              <div className="dev-id"><code>{item.id}</code> · {t('hooks.version', { number: item.secret_version })}</div>
              <details><summary>{t('hooks.count', { number: item.enabled_events.length })}</summary>
                <div className="dev-metadata dev-grants"><div className="dev-line">{item.enabled_events.map(name => <code key={name}>{name}</code>)}</div></div>
              </details>
              <div className="dev-line">
                <Button size="sm" onClick={() => show(item)}>{t('hooks.log')}</Button>
                {item.status === 'enabled' && <Button size="sm" variant="outline" onClick={() => setChange({ action: 'test', item })}>{t('hooks.test')}</Button>}
                {(['edit', item.status === 'enabled' ? 'pause' : 'resume', 'rotate', 'remove'] as const).map(action =>
                  !(item.installation && item.disabled_reason === 'grant_revoked' && action !== 'remove') && <Button key={action} size="sm" variant="ghost" className={action === 'remove' ? 'dev-danger' : ''} onClick={() => setChange({ action, item })}>{t(`hooks.${action}`)}</Button>)}
              </div>
            </article>
          </li>)}</ul>
        </section>}
      <aside className="dev-sidebar" aria-label={t('hooks.guide')}>
        {subject && company.role === 'owner' && <WebhookNotifications key={subject} subject={subject} company={company.id} live={live} />}
        <div className="dev-start">
          <h2>{t('hooks.guide')}</h2>
          <p>{t('hooks.verify')}</p><p>{t('hooks.recover')}</p>
          <div className="dev-docs"><a href={`/docs/${locale}/api/webhooks/`}>{t('hooks.docs')}<ArrowUpRight aria-hidden="true" size={16} /></a></div>
        </div>
      </aside>
    </div>}
    {change && <EndpointDialog api={client} company={company.display_name} live={live} change={change}
      refresh={refresh} close={() => setChange(undefined)} queued={event => {
        if ('item' in change) setLog(change.item);
        setWaiting(event);
      }} />}
  </div>;
}

function Refresh({ busy, refresh }: { busy: boolean; refresh: () => void }) {
  const { t } = useI18n();
  return <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>
    <RefreshCw data-icon="inline-start" aria-hidden="true" />{t('access.refresh')}
  </Button>;
}

function Log({ endpoint, active, api, queryKey, start, refresh, waiting }: {
  endpoint: Endpoint; active: boolean; api: V1Client; queryKey: string[]; start: Start; refresh: () => void; waiting?: string | undefined;
}) {
  const { t } = useI18n();
  const pages = usePages(endpoint.id);
  const [until] = useState(() => Date.now() + 60_000);
  const logs = useQuery({
    queryKey: [...queryKey, 'log', endpoint.id, pages.cursor],
    queryFn: () => unwrap(api.GET('/v1/webhook_deliveries', { params: { query: { endpoint: endpoint.id, cursor: pages.cursor, limit: 10 } } })),
    refetchInterval: query => (waiting && pages.index === 1 && Date.now() < until && !query.state.data?.data.some(item => item.event === waiting))
      || query.state.data?.data.some(item => item.state === 'sending' || item.state === 'pending') ? 5000 : false,
  });
  const enabled = active && endpoint.status === 'enabled';
  return <section className="dev-registry" tabIndex={-1} ref={pages.top} aria-labelledby="hook-log">
    <div className="dev-row">
      <h2 id="hook-log">{t('hooks.log')}</h2>
      <Refresh busy={logs.isFetching} refresh={refresh} />
    </div>
    <code>{endpoint.url}</code>
    {waiting && <div role="status" className="access-notice">{t('hooks.queued')} <code>{waiting}</code></div>}
    {logs.isPending ? <Loading /> : logs.error ? <Problem error={logs.error} retry={refresh} /> : <>
      {!logs.data.data.length && <p className="dev-empty">{t('hooks.none')}</p>}
      <ul className="dev-list">{logs.data.data.map(item => <li key={item.id}>
        <article className="dev-key">
          <div className="dev-row"><h3><code>{item.event_type}</code></h3>
            <Badge variant={item.state === 'failed' ? 'destructive' : 'secondary'}>{t(`hooks.${item.state}`)}</Badge>
          </div>
          <div className="dev-id"><Time value={item.created} /> · <code>{item.event}</code></div>
          <div className="dev-id"><code>{item.id}</code>{item.replay_of && <> · {t('hooks.replayOf')} <code>{item.replay_of}</code></>}</div>
          {item.state === 'pending' && item.next_attempt_at && <p>{t('hooks.next')} <Time value={item.next_attempt_at} /></p>}
          <div className="dev-row">
            {item.attempts.length > 0 && <details>
              <summary>{t('hooks.attempts', { number: item.attempt })}</summary>
              <ol className="dev-metadata">{item.attempts.map(entry => <li key={entry.number}>
                <Time value={entry.attempted_at} /> · {item.state === 'sending' && entry.number === item.attempt ? t('hooks.sending') : t(`hooks.results.${entry.result}`)}
                {' '}{entry.status_code} · {t('hooks.version', { number: entry.secret_version })}
              </li>)}</ol>
            </details>}
            {enabled && item.state !== 'sending' && item.state !== 'pending'
              && (item.event_type === 'webhook_endpoint.test' || endpoint.enabled_events.includes(item.event_type))
              && <Button size="sm" variant="outline" onClick={() => start({ action: 'replay', item: endpoint, delivery: item })}>{t('hooks.replay')}</Button>}
          </div>
        </article>
      </li>)}</ul>
      <Pager pages={pages} next={logs.data.next_cursor} />
    </>}
  </section>;
}

function EndpointDialog({ api, company, live, change, refresh, close, queued }: {
  api: V1Client; company: string; live: boolean; change: Change; refresh: () => void; close: () => void; queued: (event: string) => void;
}) {
  const { t } = useI18n();
  const { action } = change;
  const item = 'item' in change ? change.item : undefined;
  const edit = action === 'edit' || action === 'create';
  const [trigger] = useState(() => document.activeElement);
  const title = useRef<HTMLHeadingElement>(null);
  const [url, setUrl] = useState(item?.url ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [topics, setTopics] = useState<Topic[]>(item?.enabled_events ?? ['invoice.delivered', 'invoice.not_delivered', 'invoice.rejected']);
  const [overlap, setOverlap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [uncertain, setUncertain] = useState(false);
  const [show, setShow] = useState(false);
  // Never put a one-time signing secret in a query or mutation cache.
  const [issued, setIssued] = useState<Signing>();
  useEffect(() => {
    const hide = () => close();
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, [close]);
  useEffect(() => { if (issued || error) title.current?.focus(); }, [issued, error]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (issued || uncertain) return close();
    if (edit && !topics.length) return;
    setBusy(true);
    setError(undefined);
    try {
      if (change.action === 'create') {
        setIssued(await unwrap(api.POST('/v1/webhook_endpoints', { body: { url, description, enabled_events: topics } })));
      } else {
        const path = { id: change.item.id };
        const params = { path, header: ifMatch(change.item.version) };
        if (change.action === 'rotate') {
          setIssued(await unwrap(api.POST('/v1/webhook_endpoints/{id}/roll_secret', { params, body: { overlap_seconds: overlap ? 3600 : 0 } })));
        } else {
          if (change.action === 'remove') await unwrap(api.DELETE('/v1/webhook_endpoints/{id}', { params }));
          else if (change.action === 'test') queued((await unwrap(api.POST('/v1/webhook_endpoints/{id}/test', { params: { path } }))).event);
          else if (change.action === 'replay') queued((await unwrap(api.POST('/v1/webhook_deliveries/{id}/replay', { params: { path: { id: change.delivery.id } } }))).event);
          else await unwrap(api.PATCH('/v1/webhook_endpoints/{id}', {
            params, body: change.action === 'edit' ? { enabled_events: topics, description } : { status: change.action === 'pause' ? 'paused' : 'enabled' },
          }));
          close();
        }
      }
    } catch (issue) {
      setError(issue);
      setUncertain(!(issue instanceof V1ProblemError) || !issue.status || issue.status >= 500 || issue.status === 412);
    } finally { refresh(); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="access-dialog dev-dialog" showCloseButton={!busy}
      onInteractOutside={event => { if (issued || busy) event.preventDefault(); }}
      onCloseAutoFocus={event => { if (trigger instanceof HTMLElement && trigger.isConnected) { event.preventDefault(); trigger.focus(); } }}>
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1}>{issued ? t('hooks.signing') : t(`hooks.${action}`)}</DialogTitle>
        <DialogDescription>{company} · {t(live ? 'developers.live' : 'developers.test')}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)}>
        <fieldset disabled={busy} key={issued ? 'issued' : action}>
          {url && (item || issued) && <code>{url}</code>}
          {issued ? <>
            <p>{t('hooks.once')}</p>
            <div className="dev-line">
              <Copy label={t('developers.copySecret')} secret value={issued.secret} fallback={() => setShow(true)} />
              <Button variant="outline" type="button" onClick={() => setShow(!show)} aria-expanded={show}>{t(show ? 'developers.hide' : 'developers.show')}</Button>
            </div>
            {show && <code className="dev-reveal" translate="no" dir="ltr">{issued.secret}</code>}
            {issued.previous_secret_expires_at && <p>{t('developers.previous')} <Time value={issued.previous_secret_expires_at} /></p>}
          </> : <>
            <p>{t(`hooks.hints.${action}`)}</p>
            {change.action === 'replay' && <code>{change.delivery.event_type} · {change.delivery.event}</code>}
            {action === 'rotate' && <CheckField checked={overlap} onChange={event => setOverlap(event.target.checked)}>{t('hooks.overlap')}</CheckField>}
            {action === 'create' && <TextField autoComplete="off" type="url" required maxLength={512} label={t('hooks.url')} value={url}
              spellCheck={false} onChange={event => setUrl(event.target.value)} />}
            {edit && <>
              <TextField label={t('hooks.description')} value={description} maxLength={100} onChange={event => setDescription(event.target.value)} />
              <fieldset><legend>{t('hooks.topics')}</legend>
                <div className="hook-topics">{WEBHOOK_TOPICS.map(topic => <CheckField key={topic} checked={topics.includes(topic)}
                  onChange={event => setTopics(event.target.checked ? [...topics, topic] : topics.filter(name => name !== topic))}>
                  <code>{topic}</code>
                </CheckField>)}</div>
              </fieldset>
            </>}
            {error !== undefined && <Problem error={error} />}
            {uncertain && <p role="alert">{t('hooks.uncertain')}</p>}
          </>}
        </fieldset>
        <DialogFooter>
          {!issued && !uncertain && <Button variant="outline" type="button" onClick={close} disabled={busy}>{t('common.cancel')}</Button>}
          <Button type="submit" variant={action === 'remove' ? 'destructive' : 'default'} disabled={busy || (edit && !topics.length && !uncertain)}>
            {issued ? t('developers.saved') : uncertain ? t('common.close') : t(`hooks.${action}`)}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
