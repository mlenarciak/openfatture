import { lazy, Suspense, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { statementAccount } from '@openfatture/domain/statement-file';
import { unwrap } from '@/api/v1-client';
import { SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { INTL_LOCALE, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { Loading } from '../access/shared';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { useStatements, type Operator, type StatementContext } from './statement-context';
import { StatementImport } from './statement-import';
import { inspectList, type Movement, type MovementFilters } from './statement-model';
import type { Entry } from './statement-matching';
import './statement.css';

const Detail = lazy(() => import('./statement-detail'));

function Search({ run }: { run: (query: MovementFilters) => void }) {
  const { t } = useI18n();
  const [values, edit] = useState<MovementFilters>({});
  const valid = (!values.account || statementAccount.test(values.account)) && (!values.period || /^2\d{3}-(0[1-9]|1[0-2])$/.test(values.period));
  return <form className="bank-inputs" onSubmit={event => {
    event.preventDefault();
    if (valid) run(values);
  }}>
    <TextField name="account-filter" label={t('bank.findAccount')} maxLength={12} autoComplete="off" value={values.account ?? ''}
      error={values.account && !statementAccount.test(values.account) ? t('bank.problems.account') : undefined}
      onChange={event => edit({ ...values, account: event.target.value || undefined })} />
    <TextField name="booking-month" type="month" label={t('bank.month')} min="2000-01" max="2999-12" value={values.period ?? ''}
      onChange={event => edit({ ...values, period: event.target.value || undefined })} />
    <SelectField label={t('bank.findDirection')} value={values.direction ?? ''}
      onChange={event => edit({ ...values, direction: event.target.value as Movement['direction'] || undefined })}>
      <option value="">{t('bank.all')}</option>
      {(['credit', 'debit'] as const).map(x => <option value={x} key={x}>{t(`bank.direction.${x}`)}</option>)}
    </SelectField>
    <SelectField label={t('bank.findState')} value={values.state ?? ''}
      onChange={event => edit({ ...values, state: event.target.value as Movement['state'] || undefined })}>
      <option value="">{t('bank.all')}</option>
      {(['unmatched', 'partial', 'matched', 'excluded'] as const).map(x =>
        <option value={x} key={x}>{t(`bank.state.${x}`)}</option>)}
    </SelectField>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={!valid}>{t('bank.find')}</Button>
      <Button type="button" variant="outline" onClick={() => { edit({}); run({}); }}>{t('bank.clear')}</Button>
    </div>
  </form>;
}

export function MovementSummary({ row }: { row: Movement }) {
  const { t, locale } = useI18n();
  const stamp = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short', timeZone: ROME_TIME_ZONE });
  return <div className="bank-summary">
    <div className="bank-heading">
      <span>{row.account} · <time dateTime={row.date}>{row.date}</time></span>
      <span className="bank-state">{t(`bank.state.${row.state}`)}</span>
    </div>
    <dl className="cash-sums">
      <div><dt>{t(`bank.direction.${row.direction}`)}</dt><dd>{euro(row.amount, locale)}</dd></div>
      <div><dt>{t('bank.matched')}</dt><dd>{euro(row.matched, locale)}</dd></div>
      <div><dt>{t('bank.remaining')}</dt><dd>{euro(row.remaining, locale)}</dd></div>
    </dl>
    <details className="bank-origin"><summary>{t('bank.identify')} · <code>{row.reference_sha256.slice(0, 12)}</code></summary>
      <dl>
        <dt>{t('bank.identifier')}</dt><dd><code>{row.id}</code></dd>
        <dt>{t('bank.reference')}</dt><dd><code>{row.reference_sha256}</code></dd>
        <dt>{t('bank.evidence')}</dt><dd><code>{row.evidence_sha256}</code></dd>
        <dt>{t('bank.by')}</dt><dd><bdi>{row.actor.id}</bdi> · <time dateTime={row.created}>{stamp.format(new Date(row.created))}</time></dd>
      </dl>
    </details>
  </div>;
}

function Ledger({ ctx, who, revision }: { ctx: StatementContext; who: Operator; revision: number }) {
  const { t } = useI18n();
  const { company, live, api, prefix, operator } = ctx;
  const client = useQueryClient();
  const [opened, open] = useState<string>();
  const [saved, report] = useState<Entry>();
  function done(entry?: Entry) {
    open(undefined); report(entry);
    void client.invalidateQueries({ queryKey: [...prefix, 'movements'] });
    void client.invalidateQueries({ queryKey: [...prefix, 'payment-journal'] });
  }
  const [filters, set] = useState<MovementFilters>({});
  const pages = usePages(JSON.stringify([filters, revision]));
  const query = { ...filters, limit: 10, cursor: pages.cursor };
  const page = useQuery({
    queryKey: [...prefix, 'movements', who.subject, query, revision], retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      await operator(signal, who);
      const data = await unwrap(api.GET('/v1/statement_movements', { params: { query }, signal }));
      return inspectList(data, company, live, filters, pages.cursor);
    },
  });
  return <section className="bank-ledger" aria-label={t('bank.list')}>
    <h3>{t('bank.list')}</h3>
    <Search run={next => { open(undefined); report(undefined); set(next); pages.reset(); if (JSON.stringify(filters) === JSON.stringify(next)) void page.refetch(); }} />
    <div ref={pages.top} tabIndex={-1} aria-busy={page.isFetching} className="bank-rows">
      {saved && <p className="bank-result" role="status">{t('match.saved', { version: saved.version })} · <code>{saved.movement}</code></p>}
      {page.isPending ? <Loading /> : page.isError ? <p role="alert" className="form-failure">{t('bank.changed')}</p> : <>
        {page.data.data.length === 0 && <p>{t(page.data.has_more ? 'bank.next' : 'bank.empty')}</p>}
        {page.data.data.map(row => <article className="bank-row" key={row.review_sha256}>
          <MovementSummary row={row} />
          {opened === row.review_sha256 ? <Suspense fallback={<Loading />}>
            <Detail work={{ ctx, who, row }} done={done} close={() => open(undefined)} />
          </Suspense> : <Button type="button" className="bank-open" variant="outline" disabled={page.isFetching}
            onClick={() => { report(undefined); open(row.review_sha256); }}>{t(ctx.matchStatements ? 'match.open' : 'match.history')}</Button>}
        </article>)}
        <Pager pages={pages} next={page.data.next_cursor} />
      </>}
      <Button type="button" variant="outline" disabled={page.isFetching} onClick={() => void page.refetch()}>{t('bank.refresh')}</Button>
    </div>
  </section>;
}

export default function Statements({ company }: { company: string }) {
  const { t, locale } = useI18n();
  const ctx = useStatements(company);
  const [revision, reset] = useState(0);
  const identity = useQuery({
    queryKey: [...ctx.prefix, 'operator', ctx.importStatements, ctx.matchStatements], retry: false, gcTime: 0,
    refetchOnWindowFocus: false, queryFn: ({ signal }) => ctx.operator(signal),
  });
  if (identity.isPending) return <Loading />;
  if (identity.isError) return <p role="alert" className="form-failure">{t('bank.changed')}</p>;
  return <div className="bank-work" key={identity.data.subject}>
    <p>{t('bank.lead')} <a href={`/docs/${locale}/api/statements/`}>{t('bank.guide')}</a></p>
    {ctx.importStatements
      ? <StatementImport ctx={ctx} who={identity.data} refresh={() => reset(x => x + 1)} />
      : <p className="field-hint">{t('bank.readOnly')}</p>}
    <Ledger ctx={ctx} who={identity.data} revision={revision} />
  </div>;
}
