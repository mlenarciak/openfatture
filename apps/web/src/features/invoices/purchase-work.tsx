import './purchase-work.css';
import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Filter, Search as SearchIcon } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading, Problem, Time } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { PrivateDownload } from './download';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { categories, categoryLabel, identify, inspectResult, states, type File, type Search } from './purchase-work-model';

const PurchaseReview = lazy(() => import('./purchase-review'));

function Form({ submit }: { submit: (query: Search) => void }) {
  const { t } = useI18n();
  const [invalid, setInvalid] = useState(false);
  return <form className="work-filters" autoComplete="off" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const get = (name: string) => String(data.get(name) ?? '').trim();
    const source = identify(get('source'));
    const from = get('from');
    const through = get('through');
    if (!source || (from && through && from > through)) { setInvalid(true); return; }
    setInvalid(false);
    submit({ ...source, ...(from && { from }), ...(through && { through }),
      ...(get('supplier') && { supplier: get('supplier') }), ...(get('number') && { number: get('number') }),
      ...(get('state') && { state: get('state') as Search['state'] }), ...(get('category') && { category: get('category') as Search['category'] }),
      ...(get('missing') && { missing_metadata: true }), inspect_unindexed: !!get('inspect') });
  }} onReset={() => { setInvalid(false); submit({ inspect_unindexed: false }); }}>
    <div className="work-fields">
      <TextField name="supplier" label={t('purchaseWork.supplier')} maxLength={160} />
      <TextField name="number" label={t('purchaseWork.number')} maxLength={160} />
      <SelectField name="state" label={t('purchaseWork.state')}>
        <option value="">{t('purchaseWork.all')}</option>
        {states.map(name => <option key={name} value={name}>{t(`purchases.states.${name}`)}</option>)}
      </SelectField>
      <SelectField name="category" label={t('purchaseWork.cost')}>
        <option value="">{t('purchaseWork.all')}</option>
        {(['unclassified', 'reopened', ...categories] as const).map(name => <option key={name} value={name}>{t(categoryLabel(name))}</option>)}
      </SelectField>
    </div>
    <details>
      <summary><Filter size={16} aria-hidden="true" /> {t('purchaseWork.more')}</summary>
      <div className="work-fields">
        <TextField type="date" name="from" label={t('purchaseWork.from')} />
        <TextField type="date" name="through" label={t('purchaseWork.through')} />
        <TextField className="work-wide" name="source" maxLength={64} label={t('purchaseWork.source')} hint={t('purchaseWork.hint')} />
        <CheckField name="missing">{t('purchaseWork.missing')}</CheckField>
        <div><CheckField name="inspect">{t('purchaseWork.inspect')}</CheckField>
          <p className="field-hint">{t('purchaseWork.archive')}</p></div>
      </div>
    </details>
    {invalid && <p role="alert" className="form-failure">{t('purchaseWork.invalid')}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit"><SearchIcon data-icon="inline-start" aria-hidden="true" />{t('purchaseWork.search')}</Button>
      <Button variant="outline" type="reset">{t('purchaseWork.clear')}</Button>
    </div>
  </form>;
}

function Summary({ file, active, show }: { file: File; active: boolean; show: () => void }) {
  const { t, date, locale } = useI18n();
  return <article className="work-match">
    <div className="work-match-heading">
      <div>
        <h3>{file.supplier?.name ?? t('purchaseWork.unknown')}</h3>
        <p>{file.supplier?.vat_country}{file.supplier?.vat_number} · {t('received.identifier', { id: file.sdi_id })}</p>
        <p>{file.file_name} · <Time value={file.received_at} /></p>
      </div>
      <Button type="button" size="sm" variant="outline" aria-pressed={active} onClick={show}>{t('purchaseWork.review')}</Button>
    </div>
    {!file.metadata_present && <p className="field-warning">{t('purchaseWork.noMetadata')}</p>}
    {file.incomplete && <p className="field-warning">{t('purchaseWork.partial')}</p>}
    {file.documents.map(doc => <div key={doc.body_index} className="work-line">
      <div>
        <strong>{doc.body_index ? t('purchases.body', { number: doc.body_index }) : t('purchases.file')}</strong>
        {doc.number && <p>{doc.document_type} · {doc.number}</p>}
        {doc.date && <p>{date(doc.date, 'long')}</p>}
      </div>
      <div><strong>{t(`purchases.states.${doc.state}`)}</strong>
        {doc.reason && <p>{t(`purchases.reason.why_${doc.reason}`)}</p>}
        {doc.purchase && <p>{t(categoryLabel(doc.category ?? (doc.classification_reopened ? 'reopened' : 'unclassified')))}</p>}
      </div>
      {doc.document_total && <strong className="money">{doc.currency === 'EUR'
        ? euro(doc.document_total, locale) : doc.document_total + ' ' + (doc.currency ?? '')}</strong>}
    </div>)}
  </article>;
}

function Review({ company, live, file, close }: { company: string; live: boolean; file: File; close: () => void }) {
  const { t } = useI18n();
  return <section className="work-review">
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" autoFocus type="button" onClick={close}>{t('purchaseWork.close')}</Button>
      {live && <PrivateDownload company={company} file={{ kind: 'received', row: {
        object: 'received_invoice', livemode: true, id: file.received_invoice, sha256: file.sha256,
        received_at: file.received_at, sdi_id: file.sdi_id, file_name: file.file_name,
      } }} />}
    </div>
    <strong>{file.file_name} · {t('received.identifier', { id: file.sdi_id })}</strong>
    <Suspense fallback={<Loading />}><PurchaseReview key={file.received_invoice} company={company} id={file.received_invoice} digest={file.sha256} /></Suspense>
  </section>;
}

export default function PurchaseWork({ company }: { company: string }) {
  const { t } = useI18n();
  const { api, live, session, keys } = useBilling(company);
  const [opened, setOpened] = useState<File>();
  const [request, setRequest] = useState<{ filters: Search; revision: number }>({ filters: { inspect_unindexed: false }, revision: 0 });
  const pages = usePages(String(request.revision));
  const { cursor } = pages;
  const query = useQuery({
    queryKey: [...keys.received(company), 'work', request, cursor, session?.subject],
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const response = await unwrap(api.POST('/v1/purchase_inbox/search', { params: { query: { cursor, limit: 12 } }, body: request.filters, signal }));
      return inspectResult(response, company, live, request.filters, cursor);
    },
  });
  const result = query.data;
  return <section className="purchase-work" aria-label={t('purchaseWork.title')}>
    <div><h2>{t('purchaseWork.title')}</h2><p>{t('purchaseWork.lead')}</p></div>
    <Form submit={filters => { setOpened(undefined); setRequest(previous => ({ filters, revision: previous.revision + 1 })); }} />
    <div ref={pages.top} tabIndex={-1} aria-busy={query.isFetching} className="grid gap-3 min-w-0">
      {opened && <Review key={opened.received_invoice} file={opened} live={live} company={company}
        close={() => { setOpened(undefined); pages.top.current?.focus(); }} />}
      {query.isPending ? <Loading /> : query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : result && <>
        <div className="work-counts">
          <strong>{t('purchaseWork.totals', { count: result.page.files_examined })}</strong>
          <dl>{states.map(name => <div key={name}><dt>{t(`purchases.states.${name}`)}</dt><dd>{result.page[name]}</dd></div>)}</dl>
          {!!result.page.incomplete_files && <p className="field-warning">{t('purchaseWork.incomplete', { count: result.page.incomplete_files })}</p>}
        </div>
        <h2>{t('purchaseWork.matches')}</h2>
        {!result.data.length && <p role="status">{t('purchaseWork.empty')}</p>}
        {result.data.map(file => <Summary key={file.received_invoice} file={file} active={file.received_invoice === opened?.received_invoice}
          show={() => setOpened(file)} />)}
        {result.has_more && <p className="field-hint">{t('purchaseWork.next')}</p>}
        <Pager pages={{ ...pages, previous: () => { setOpened(undefined); pages.previous(); },
          next: value => { setOpened(undefined); pages.next(value); } }} next={result.next_cursor} />
      </>}
    </div>
  </section>;
}
