import './request-logs.css';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, RefreshCw, Search as SearchIcon } from 'lucide-react';
import { V1ProblemError } from '@/api/v1-client';
import { SelectField, TextField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { PILOT_CONTACT } from '@/lib/pilot-contact';
import { useDeadline } from '../access/access-clock';
import type { Membership } from '../access/rights';
import { Header, Loading, Problem, Time } from '../access/shared';
import { Pager, usePages } from '../invoices/pagination';
import { Copy } from './examples';
import { loadLog, methods, searchTerms, supportNote, type Entry, type Search } from './request-log-model';

const trace = 'OpenFatture-Trace: record';

function Introduction() {
  const { t, locale } = useI18n();
  const anchor = locale === 'it' ? 'registra-una-chiamata-api' : 'record-one-api-call';
  return <section className="trace-start" aria-labelledby="trace-start">
    <div className="grid gap-2">
      <h2 id="trace-start">{t('traces.start')}</h2>
      <p>{t('traces.info')}</p>
      <div className="dev-line"><code>{trace}</code><Copy label={t('traces.header')} value={trace} /></div>
    </div>
    <div className="grid gap-2">
      <p>{t('traces.limit')}</p>
      <a href={`/docs/${locale}/api/requests/#${anchor}`} target="_blank" rel="noopener noreferrer">
        {t('traces.guide')} <ArrowUpRight aria-hidden="true" size={16} />
      </a>
    </div>
  </section>;
}

function Call({ row, byKey }: { row: Entry; byKey: () => void }) {
  const { t } = useI18n();
  const note = supportNote(row);
  return <details className="trace-call">
    <summary>
      <span className="trace-line">
        <Badge variant={row.status >= 400 ? 'destructive' : 'secondary'}>{t('traces.http', { number: row.status })}</Badge>
        <code>{row.method} {row.operation_id}</code>
        <Time value={row.recorded_at} />
        <span>{t('traces.ms', { value: row.duration_ms })}</span>
      </span>
      <span className="dev-line">
        <code>{row.id}</code>
        {row.idempotent_replayed && <Badge variant="outline">{t('traces.replay')}</Badge>}
      </span>
    </summary>
    <div className="trace-detail">
      <div className="grid gap-3">
        <div className="dev-line"><code>{row.id}</code><Copy label={t('traces.identifier')} value={row.id} /></div>
        <dl className="dev-dates">
          <div><dt>{t('traces.version')}</dt><dd>{row.api_version}</dd></div>
          <div><dt>{t('traces.duration')}</dt><dd>{t('traces.ms', { value: row.duration_ms })}</dd></div>
          <div><dt>{t('traces.expires')}</dt><dd><Time value={row.expires_at} /></dd></div>
          <div><dt>{t('traces.key')}</dt><dd><code>{row.api_key_id}</code></dd></div>
        </dl>
        <Button type="button" className="justify-self-start" variant="outline" size="sm" onClick={byKey}>{t('traces.byKey')}</Button>
      </div>
      <div className="grid gap-2">
        <div className="dev-line"><strong>{t('traces.note')}</strong><Copy label={t('traces.note')} value={note} /></div>
        <pre><code>{note}</code></pre>
        <p>{t('traces.privacy')}</p>
        <a href={`mailto:${PILOT_CONTACT}`}>{t('traces.feedback')}</a>
      </div>
    </div>
  </details>;
}

export default function RequestLogs({ company, live, back }: { company: Membership; live: boolean; back: () => void }) {
  const { t } = useI18n();
  const mode = live ? 'live' : 'test';
  const [name, setName] = useState('');
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [secret, warn] = useState(false);
  const [terms, setTerms] = useState<Search>({});
  const pages = usePages(JSON.stringify(terms));
  const result = useQuery({
    queryKey: ['v1', company.id, mode, 'request_logs', terms, pages.cursor],
    queryFn: ({ signal }) => loadLog(company.id, mode, terms, pages.cursor, signal),
    refetchOnWindowFocus: 'always', retry: false, gcTime: 0,
  });
  const cutoff = useDeadline(result.data?.data.map(row => row.expires_at) ?? []);
  const rows = result.data?.data.filter(row => Date.parse(row.expires_at) > cutoff);
  const query = searchTerms(name, method, status);
  const applied = Object.keys(terms).length > 0;
  const missing = terms.id && result.error instanceof V1ProblemError && result.error.problem.status === 404;
  function apply(next: Search) {
    setName(next.id ?? next.api_key_id ?? next.operation_id ?? '');
    setMethod(next.method ?? ''); setStatus(next.status ? String(next.status) : '');
    warn(false); pages.reset(); setTerms(next);
    if (!pages.cursor && JSON.stringify(terms) === JSON.stringify(next)) void result.refetch();
    pages.top.current?.focus();
  }
  function change(input: string) {
    const key = /of_(?:test|live|manage)_/i.test(input);
    setName(key ? '' : input); warn(key);
  }
  return <div className="access-page dev-page trace-page">
    <Header title={t('traces.title')} description={<>{company.display_name} · <Badge variant={live ? 'destructive' : 'secondary'}>{t(`developers.${mode}`)}</Badge></>}>
      <Button variant="outline" onClick={back}><ArrowLeft aria-hidden="true" data-icon="inline-start" />{t('developers.keys')}</Button>
    </Header>
    <Introduction />
    <form className="trace-filters" aria-label={t('traces.filter')} onSubmit={event => {
      event.preventDefault();
      if (query && !secret) apply(query);
    }}>
      <TextField name="log_match" label={t('traces.query')} value={name} onChange={event => change(event.currentTarget.value)}
        hint={t(query?.id ? 'traces.single' : 'traces.hint')} autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={96}
        error={secret ? t('traces.secret') : !searchTerms(name, '', '') ? t('traces.bad') : undefined} />
      <SelectField name="log_method" label={t('traces.method')} value={method} onChange={event => setMethod(event.currentTarget.value)} disabled={!!query?.id}>
        <Option value="">{t('traces.any')}</Option>
        {methods.map(item => <Option value={item} key={item}>{item}</Option>)}
      </SelectField>
      <TextField name="log_status" label={t('traces.status')} value={status} onChange={event => setStatus(event.currentTarget.value)}
        autoComplete="off" inputMode="numeric" maxLength={3} disabled={!!query?.id} placeholder="422"
        error={!query?.id && !searchTerms('', '', status) ? t('traces.bad') : undefined} />
      <div className="dev-line">
        <Button type="submit" disabled={!query || secret}><SearchIcon data-icon="inline-start" aria-hidden="true" />{t('traces.filter')}</Button>
        <Button type="button" variant="outline" onClick={() => apply({})}>{t('traces.reset')}</Button>
      </div>
    </form>
    <section className="dev-registry" aria-labelledby="trace-results">
      <div className="dev-row" ref={pages.top} tabIndex={-1}>
        <h2 id="trace-results">{t(applied ? 'traces.results' : 'traces.recent')}</h2>
        <Button type="button" size="sm" variant="outline" disabled={result.isFetching} onClick={() => void result.refetch()}>
          <RefreshCw data-icon="inline-start" aria-hidden="true" />{t('access.refresh')}
        </Button>
      </div>
      {result.isFetching ? <Loading /> : missing ? <p role="status">{t('traces.missing')}</p> : result.error
        ? <Problem error={result.error} retry={() => void result.refetch()} />
        : result.data && rows && <>
          {rows.length ? <ul className="dev-list">
            {rows.map(row => <li key={row.id}><Call row={row} byKey={() => apply({ api_key_id: row.api_key_id })} /></li>)}
          </ul> : <p role="status">{t(result.data.has_more ? 'traces.more' : applied || pages.cursor ? 'traces.none' : 'traces.empty')}</p>}
          <Pager pages={pages} next={result.data.next_cursor} />
        </>}
    </section>
  </div>;
}
