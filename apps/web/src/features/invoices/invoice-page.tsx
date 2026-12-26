/**
 * An invoice once finalized (plan §3.8, §2.1.4; PR-35's statuses): what it is now, in words, its status timeline
 * (finalized, queued, sending, received by SdI, the outcome) and every transmission attempt ("tentativo 2 di 2"),
 * then what to do next: send it, send it again, or "Correggi e reinvia" after a rejection, which keeps the number
 * and the date. The page reads the invoice again every 1.5 s while SdI has not answered.
 */
import { ContactPanel } from './customer-notices-panel';
import { ActivityPanel } from './activity-panel';
import { HistoricalPanel } from './historical-credit-panel';
import { PreservationPanel } from './preservation-panel';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CircleDashed, CopyPlus, Download, Printer, FlaskConical, LoaderCircle, PencilLine, X } from 'lucide-react';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { saveBlob } from '@/lib/download';
import { errorMessage, LocalizedError, INTL_LOCALE, useI18n, type MessageKey } from '@/i18n';
import { Badge } from '@/components/ui/badge';
import { useRights } from '../access/rights';
import { Button } from '@/components/ui/button';
import { ApiSnippet } from './api-snippet';
import { assertCurrent, useBilling } from './billing';
import { directDocument } from './direct-action';
import { PdfDownload } from './download';
import { AttemptEvidence } from './received';
import { DirectSend, DirectStored } from './direct-confirm';
import { DiscardInvoice } from './discard';
import { canCopy, downloadable, ifMatch, IN_FLIGHT, SENT, statusKey, statusLabel, type Invoice, type Status, type Transmission } from './model';
import { docLabel } from './vat-model';
import { DocumentView } from './preview';
import { DeliveryOrigin } from './delivery-origin';
import { repeatable } from './recurrence-source';
import { RecurrenceOrigin } from './recurrence-origin';
import { QuoteOrigin } from './quote-origin';
import { Failure, PageTitle } from './routes';
import { FinalizeDialog, ReceiptPanel, SendPanel, type Outcome } from './send';

/** The test-mode badge, in the banner's colours and with its flask: next to every status and title in test mode. */
export function TestBadge() {
  const { t } = useI18n();
  return <Badge variant="outline" className="test-badge"><FlaskConical aria-hidden="true" />{t('workspace.test.badge')}</Badge>;
}

/** A status in words, with a TEST badge in test mode: never colour alone (ux-benchmark §7.11). */
export function StatusBadge({ status, livemode, abroad }: { status: Status; livemode: boolean; abroad?: boolean }) {
  const { t } = useI18n();
  return <span className="status-badges"><Badge variant={status === 'draft' ? 'outline' : 'secondary'} data-outcome={livemode ? status : undefined} data-failed={status === 'rejected' || status === 'transmission_failed' || undefined}>{t(statusLabel(status, livemode, abroad))}</Badge>{!livemode && <TestBadge />}</span>;
}

/** SdI's errors on a file: the code, its official description (Italian), what it means and how to fix it, and where. */
export function SdiErrors({ errors }: { errors: NonNullable<Invoice['sdi']>['errors'] }) {
  const { t, locale } = useI18n();
  return <ul className="sdi-errors">{errors.map((error, index) => <li key={index}><strong>{error.code}</strong> <span lang="it">{error.description}</span>
    <p>{error.summary} {error.hint}</p>{error.fatturapa_path && <p><code>{error.fatturapa_path}</code></p>}
    <a className="underline" target="_blank" rel="noopener noreferrer" href={`/docs/${locale}/reference/scarti/${/^\d{5}$/.test(error.code) ? error.code + '/' : ''}`}>
      {t('invoices.send.help', { code: error.code })}
    </a></li>)}</ul>;
}

/** A customer abroad: SdI accepts the file under XXXXXXX but delivers it to nobody (the issuer sends it by other means). */
const abroad = (invoice: Invoice) => invoice.customer_details.type.startsWith('foreign_');

type StepKey = 'finalized' | 'queued' | 'in_flight' | 'submitted' | 'outcome';
type Step = { key: StepKey; state: 'done' | 'current' | 'failed' | 'todo'; title: MessageKey; at?: string | null };
/** The phases of an invoice from finalize to SdI's answer, from the status of its best attempt (§3.8). */
export function timelineOf(invoice: Invoice): Step[] {
  const { status } = invoice;
  if (status === 'draft' || status === 'voided') return [];
  // In test mode every answer is the simulator's, and the titles say so.
  const said = (key: 'in_flight' | 'submitted' | 'delivered' | 'deliveredForeign' | 'not_delivered' | 'rejected' | 'transmission_failed'): MessageKey => (invoice.livemode ? `invoices.timeline.${key}` : `invoices.timeline.test.${key}`);
  // A rejected invoice corrected and finalized again keeps its earlier attempts: it waits to be sent again.
  const sdi = SENT.includes(status) ? invoice.sdi : null;
  const phase = sdi?.phase;
  const answered = status === 'delivered' || status === 'not_delivered' || status === 'rejected';
  const outcome: Step = status === 'delivered' ? { key: 'outcome', state: 'done', title: said(abroad(invoice) ? 'deliveredForeign' : 'delivered'), at: sdi?.delivered_at }
    : status === 'not_delivered' ? { key: 'outcome', state: 'done', title: said('not_delivered'), at: sdi?.available_at }
      : status === 'rejected' || status === 'transmission_failed' ? { key: 'outcome', state: 'failed', title: said(status) }
        : { key: 'outcome', state: 'todo', title: 'invoices.timeline.outcome' };
  const steps: Step[] = [
    { key: 'finalized', state: 'done', title: 'invoices.timeline.finalized', at: invoice.finalized_at },
    { key: 'queued', state: !sdi || phase === 'queued' ? 'current' : 'done', title: sdi ? 'invoices.timeline.queued' : 'invoices.timeline.toSend', at: sdi?.sent_at },
    { key: 'in_flight', state: phase === 'in_flight' || phase === 'reconciling' ? 'current' : answered || status === 'submitted' || status === 'transmission_failed' ? 'done' : 'todo', title: phase === 'reconciling' ? 'invoices.timeline.reconciling' : said('in_flight') },
    { key: 'submitted', state: status === 'submitted' ? 'current' : answered ? 'done' : 'todo', title: said('submitted') },
    outcome,
  ];
  // A transmission failure never reached SdI.
  return status === 'transmission_failed' ? steps.filter(step => step.key !== 'submitted') : steps;
}

function Timeline({ invoice }: { invoice: Invoice }) {
  const { t, date, locale } = useI18n();
  const time = new Intl.DateTimeFormat(INTL_LOCALE[locale], { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
  const icon = { done: <Check size={16} aria-hidden="true" />, current: <LoaderCircle size={16} className="spin" aria-hidden="true" />, failed: <X size={16} aria-hidden="true" />, todo: <CircleDashed size={16} aria-hidden="true" /> };
  return <section aria-labelledby="timeline-title" className="timeline-section">
    <h2 id="timeline-title">{t('invoices.timeline.title')}</h2>
    <ol className="timeline">{timelineOf(invoice).map(step => <li key={step.key} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
      {icon[step.state]}<div><strong>{t(step.title)}</strong><span className="sr-only"> ({t(`invoices.timeline.state.${step.state}`)})</span>{step.at && <span className="timeline-at">{date(step.at, 'long')} {time.format(new Date(step.at))}</span>}</div>
    </li>)}</ol>
  </section>;
}

function Attempts({ attempts, livemode, company }: { attempts: Transmission[]; livemode: boolean; company: string }) {
  const { t } = useI18n();
  return <section aria-labelledby="attempts-title" className="attempts">
    <h2 id="attempts-title">{t('invoices.attempts.title')}</h2>
    <ol>{attempts.map(attempt => <li id={'transmission-' + attempt.number} tabIndex={-1} key={attempt.number}>
      <p><strong>{t('invoices.attempts.number', { number: attempt.number, total: attempts.length })}</strong> · {t(`invoices.attempts.state.${attempt.state}`)}{attempt.test_scenario ? <> · {t('invoices.attempts.simulated', { outcome: t(`invoices.send.outcome.${attempt.test_scenario.outcome as Outcome}.label`) })}</> : !livemode && <> · {t('invoices.attempts.sandbox')}</>}</p>
      <dl>
        {attempt.file_name && <><dt>{t('invoices.attempts.file')}</dt><dd>{attempt.file_name}</dd></>}
        {attempt.sdi_id && <><dt>{t('invoices.attempts.sdiId')}</dt><dd>{attempt.sdi_id}</dd></>}
      </dl>
      <AttemptEvidence company={company} attempt={attempt} />
      {attempt.errors.length > 0 && <SdiErrors errors={attempt.errors} />}
      {attempt.issues.length > 0 && <ul className="sdi-errors">{attempt.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>}
    </li>)}</ol>
  </section>;
}

/** Hosted storage returns a temporary URL. Local storage returns the original XML bytes even with redirect=false. */
function XmlDownload({ company, invoice }: { company: string; invoice: Invoice }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true); setFailure('');
    try {
      const request = boundV1(company, 'test').GET('/v1/invoices/{id}/xml', { params: { path: { id: invoice.id }, query: { redirect: 'false' } }, parseAs: 'blob' });
      const file = await unwrap(request);
      const { response } = await request;
      if (file.type.split(';')[0] === 'application/xml') {
        const name = response.headers.get('Content-Disposition')?.match(/filename="([\w.-]+\.xml)"/i)?.[1];
        saveBlob(file, name ?? `${invoice.id}.xml`);
        return;
      }
      const link = file.type.split(';')[0] === 'application/json' ? JSON.parse(await file.text()) as { url?: unknown } : undefined;
      // Only the storage's https link (or this origin, in local runs) is opened: never another host or scheme.
      const url = typeof link?.url === 'string' ? downloadable(link.url, window.location.href) : undefined;
      if (url) window.location.assign(url.href);
      else setFailure(t('invoices.download.failed'));
    }
    catch (error) { setFailure(errorMessage(error, i18n)); }
    finally { setBusy(false); }
  }
  return <div className="download">
    <Button variant="outline" onClick={() => void download()} disabled={busy}>{busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Download data-icon="inline-start" aria-hidden="true" />}{t('invoices.download.button')}</Button>
    <p className="field-hint">{t(invoice.livemode ? 'invoices.download.live' : 'invoices.download.test')}</p>
    {failure && <p className="form-failure" role="alert">{failure}</p>}
  </div>;
}

type Adjustment = 'credit_note' | 'debit_note';
function Adjustments({ company, source }: { company: string; source: Invoice }) {
  const i18n = useI18n();
  const { t } = i18n;
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { api, keys, live, session, check } = useBilling(company);
  const references = useRef<Partial<Record<Adjustment, string>>>({});
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function create(type: Adjustment) {
    if (pending.current || live !== source.livemode ||
        (session && (!directDocument(source, session.opened.fiscal) || source.tax_regime === 'RF19'))) return;
    const { signal } = pending.current = new AbortController();
    setBusy(true); setFailure('');
    const client_reference_id = references.current[type] ??= crypto.randomUUID();
    try {
      if (session) await assertCurrent(session, signal);
      signal.throwIfAborted();
      let id: string;
      try {
        const created = await unwrap(api.POST(`/v1/invoices/{id}/${type}`, {
          params: { path: { id: source.id }, header: { ...ifMatch(source.version), 'Idempotency-Key': client_reference_id } }, body: { client_reference_id }, signal,
        }));
        if (signal.aborted) return;
        if (created.type !== type || created.origin_invoice !== source.id || created.client_reference_id !== client_reference_id ||
            (session && !directDocument(created, session.opened.fiscal))) throw new LocalizedError('direct.changed');
        cache.setQueryData(keys.invoice(company, created.id), check(created));
        id = created.id;
      } catch (error) {
        // If a committed write lost its response, a retry never creates a second adjustment.
        if (!(error instanceof V1ProblemError) || error.status !== 409) throw error;
        const page = await unwrap(api.GET('/v1/invoices', { signal, params: { query: { client_reference_id } } }));
        const existing = page.data.find(item => item.livemode === live && item.client_reference_id === client_reference_id && item.type === type && item.origin_invoice === source.id);
        if (!existing) throw error;
        id = existing.id;
      }
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      if (!signal.aborted) await navigate({ to: live ? '/reale/fatture/$id' : '/fatture/$id', params: { id }, state: { workspaceCompany: company } });
    } catch (error) {
      if (!signal.aborted) { setFailure(errorMessage(error, i18n)); pending.current = null; setBusy(false); }
    }
  }
  return <section className="next-step" aria-labelledby="adjust-title">
    <h2 id="adjust-title">{t('srl.doc.revise')}</h2>
    <p>{t('srl.doc.reviseHint')}</p>
    <div className="document-actions">
      <Button variant="outline" disabled={busy} onClick={() => void create('credit_note')}>{t('srl.doc.TD04')}</Button>
      <Button variant="outline" disabled={busy} onClick={() => void create('debit_note')}>{t('srl.doc.TD05')}</Button>
    </div>
    {failure && <p className="form-failure" role="alert">{failure}</p>}
  </section>;
}

/** `refresh`: a failed or paused re-read of an invoice in transmission, said without hiding the page. */
const DocumentBalance = lazy(async () => ({ default: (await import('./balances')).DocumentBalance }));

export function InvoiceDetail({ company, invoice, refresh }: { company: string; invoice: Invoice; refresh?: string }) {
  const { invoices, issue, send, draft, customers, collections, manages, prepareRecurring } = useRights();
  const { live, session, keys, api, invoiceAt, check } = useBilling(company);
  const [confirm, setConfirm] = useState<Invoice>();
  const i18n = useI18n();
  const { t } = i18n;
  const cache = useQueryClient();
  const sent = SENT.includes(invoice.status);
  const hasAttempts = sent || !!invoice.sdi?.attempts;
  const attempts = useQuery({
    queryKey: [...keys.transmissions(company, invoice.id), invoice.version], enabled: hasAttempts,
    queryFn: async () => {
      const result = await unwrap(api.GET('/v1/invoices/{id}/transmissions', { params: { path: { id: invoice.id } } }));
      for (const attempt of result.data) {
        if (check(attempt).invoice !== invoice.id) throw new LocalizedError('direct.changed');
      }
      return result;
    },
    placeholderData: (previous, query) => !live && query?.queryKey[4] === invoice.id ? previous : undefined,
  });
  const [reopening, setReopening] = useState(false);
  const reopenPending = useRef<AbortController | null>(null);
  useEffect(() => () => reopenPending.current?.abort(), []);
  const [failure, setFailure] = useState('');
  async function reopen() {
    if (reopenPending.current) return;
    const { signal } = reopenPending.current = new AbortController();
    setReopening(true); setFailure('');
    try {
      if (session) await assertCurrent(session, signal);
      signal.throwIfAborted();
      const result = await unwrap(api.POST('/v1/invoices/{id}/reopen', { signal, params: { path: { id: invoice.id }, header: ifMatch(invoice.version) } }));
      if (signal.aborted) return;
      cache.setQueryData(keys.invoice(company, invoice.id), invoiceAt(result, invoice.id));
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
    }
    catch (error) { if (!signal.aborted) { reopenPending.current = null; setFailure(errorMessage(error, i18n)); setReopening(false); } }
  }
  const title = invoice.type !== 'invoice' ? [t(docLabel(invoice.document_type)), invoice.number].filter(Boolean).join(' · ') : invoice.number ? t('invoices.number', { number: invoice.number }) : t('invoices.page.untitled');
  // In test mode the explanation starts from the simulator, then says what the answer would mean for a real invoice.
  const explain = invoice.status === 'delivered' && abroad(invoice) ? 'deliveredForeign' : invoice.status;
  const explainKey = (!invoice.livemode && (sent || invoice.status === 'finalized') ? `invoices.explainTest.${explain}` : invoice.status === 'delivered' ? `invoices.explain.${explain}` : statusKey(invoice.status, 'explain')) as MessageKey;
  // While an operator checks the send, the API refuses every action: none is offered.
  const alarm = invoice.sdi?.operator_alarm === true;
  // An issuer reviewing a stored draft cannot rederive it by saving the editor. A fresh GET can
  // flag the old snapshot, but only a separate draft write can replace it.
  const stale = invoice.status === 'draft' && invoice.tax_regime !== 'RF19' && invoice.derivation_stale;
  const fixable = issue && (!invoice.origin_import || manages) && !alarm && (!live || (directDocument(invoice, session?.opened.fiscal) && !invoice.exported_at && !invoice.artifacts.canonical?.downloaded_at &&
    !invoice.sdi?.phase && invoice.fiscal_issuance === 'not_issued' && invoice.status !== 'transmission_failed')) &&
    (invoice.status === 'rejected' || invoice.status === 'finalized' || invoice.status === 'transmission_failed');
  return <div className="invoice-page invoice-detail">
    {!invoice.livemode && <strong className="print-note">{t('invoices.tools.watermark')}</strong>}
    <div className="page-heading">
      <PageTitle text={title}>{title}</PageTitle>
      <StatusBadge status={invoice.status} livemode={invoice.livemode} abroad={abroad(invoice)} />
      {!invoice.derivation_stale && !alarm && !reopening && <PdfDownload company={company} invoice={invoice} />}
    </div>
    <div className="status-summary">
      <p role="status">{!live && <strong>{t(statusLabel(invoice.status, false, abroad(invoice)))}. </strong>}
        {t(invoice.status === 'draft' && invoice.number ? 'invoices.explain.held' : explainKey)}
        {IN_FLIGHT.includes(invoice.status) && <> {refresh ?? t(live ? 'direct.background' : 'invoices.explain.polling')}</>}
      </p>
      {live && IN_FLIGHT.includes(invoice.status) && <Button asChild size="sm" variant="outline">
        <Link to="/reale/fatture" state={{ workspaceCompany: company }}>{t('direct.toList')}</Link>
      </Button>}
    </div>
    {invoice.origin_deliveries && <DeliveryOrigin company={company} invoice={invoice} />}
    {invoice.origin_recurrence && <RecurrenceOrigin company={company} invoice={invoice} />}
    {invoice.origin_quote && <QuoteOrigin company={company} invoice={invoice} />}
    <div className="invoice-columns">
      <div className="invoice-history">
        {alarm && <p className="form-failure">{t('invoices.explain.operator')}</p>}
        {!issue && !draft && !send && <p className="field-hint">{t('invoices.readOnly')}</p>}
        {invoice.status !== 'voided' && invoice.status !== 'draft' && <Timeline invoice={invoice} />}
        {invoices && !alarm && invoice.sdi && invoice.fiscal_issuance === 'issued' && invoice.status === 'not_delivered' &&
          <ContactPanel key={'contact-' + invoice.id + '-' + invoice.version} company={company}
            invoice={{ id: invoice.id, livemode: invoice.livemode, version: invoice.version, sdi: invoice.sdi }} />}
        {invoices && !alarm && invoice.sdi && invoice.fiscal_issuance === 'issued' && (invoice.status === 'delivered' || invoice.status === 'not_delivered') &&
          <ActivityPanel key={'activity-' + invoice.id} company={company} source={{ invoice, attempts: attempts.data?.data }} />}
        {collections && invoices && !alarm && invoice.sdi && invoice.type !== 'credit_note' && invoice.fiscal_issuance === 'issued' &&
          (invoice.status === 'delivered' || invoice.status === 'not_delivered') &&
          <Suspense fallback={null}><DocumentBalance key={invoice.id} company={company} id={invoice.id} inline /></Suspense>}
        {!alarm && invoice.sdi && invoice.fiscal_issuance === 'issued' && (invoice.status === 'delivered' || invoice.status === 'not_delivered') &&
          <PreservationPanel key={'preservation-' + invoice.id} company={company} source={invoice.id} />}
        {issue && live && !alarm && invoice.status === 'draft' && (!draft || (invoice.origin_deliveries && !customers)) && (!invoice.origin_import || manages) &&
          <DirectStored company={company} invoice={invoice} />}
        {issue && !live && !alarm && (!invoice.origin_import || manages) && invoice.status === 'draft' && (stale ? <section className="next-step">
          <p role="alert">{t('srl.recheck.stale')}</p>
          <Button variant="outline" onClick={() => {
            setConfirm(undefined);
            void cache.invalidateQueries({ queryKey: keys.invoice(company, invoice.id), exact: true });
          }}>{t('srl.recheck.reload')}</Button>
        </section> : <Button onClick={() => setConfirm(invoice)}>{t('invoices.editor.finalize')}</Button>)}
        {!live && confirm && !stale && confirm.version === invoice.version && <FinalizeDialog company={company} invoice={confirm} onClose={() => setConfirm(undefined)} />}
        {send && !invoice.livemode && !alarm && invoice.status === 'submitted' && invoice.sdi?.adapter === 'sandbox' &&
          <ReceiptPanel key={invoice.sdi.best_attempt} company={company} invoice={invoice} />}
        {send && (!invoice.origin_import || manages) && !alarm && (invoice.status === 'finalized' || invoice.status === 'transmission_failed') && (live
          ? <DirectSend company={company} invoice={invoice} />
          : <SendPanel company={company} invoice={invoice} />)}
        {!alarm && invoice.sdi && invoice.sdi.phase !== 'reconciling' && invoices && draft && send &&
          (!live || (session?.opened.fiscal?.profile.tax_regime === 'RF01' && directDocument(invoice, session.opened.fiscal))) &&
          invoice.type === 'invoice' && invoice.fiscal_issuance === 'issued' &&
          (invoice.status === 'delivered' || invoice.status === 'not_delivered') &&
          <Adjustments key={invoice.id} company={company} source={invoice} />}
        {fixable && <section className="next-step" aria-labelledby="fix-title">
          <h2 id="fix-title">{t(invoice.status === 'rejected' ? 'invoices.fix.title' : 'invoices.reopen.title')}</h2>
          <p>{t(invoice.status === 'rejected' ? (invoice.livemode ? 'invoices.fix.lead' : 'invoices.fix.leadTest') : invoice.status === 'transmission_failed' ? 'invoices.reopen.leadFailed' : 'invoices.reopen.lead')}</p>
          <div><Button variant={invoice.status === 'rejected' ? 'default' : 'outline'} onClick={() => void reopen()} disabled={reopening}>{reopening ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <PencilLine data-icon="inline-start" aria-hidden="true" />}{t(invoice.status === 'rejected' ? 'invoices.fix.button' : 'invoices.reopen.button')}</Button></div>
          {failure && <p className="form-failure" role="alert">{failure}</p>}
        </section>}
        <div className="document-actions">
          {!live && invoice.artifacts.canonical && <XmlDownload company={company} invoice={invoice} />}
          {!invoice.livemode && <Button variant="outline" onClick={() => window.print()}><Printer data-icon="inline-start" aria-hidden="true" />{t('invoices.tools.print')}</Button>}
          {prepareRecurring && !alarm && repeatable(invoice, live) && <Button asChild variant="outline">
            <Link to={live ? '/reale/fatture/ricorrenti/$id' : '/fatture/ricorrenti/$id'} params={{ id: invoice.id }} state={{ workspaceCompany: company }}>
              {t('plan.create')}
            </Link>
          </Button>}
          {draft && customers && !alarm && canCopy(invoice) && <Button asChild variant="outline">
            <Link to="/fatture/$id" params={{ id: 'nuova' }} state={{ copyInvoice: invoice.id }}>
              <CopyPlus data-icon="inline-start" aria-hidden="true" />{t('invoices.tools.copy')}
            </Link>
          </Button>}
        </div>
        {invoice.origin_import && <HistoricalPanel company={company} source={invoice.origin_import.id} digest={invoice.origin_import.sha256} linked />}
        {invoice.origin_invoice && <Link to={live ? '/reale/fatture/$id' : '/fatture/$id'} state={{ workspaceCompany: company }} params={{ id: invoice.origin_invoice }}>{t('srl.doc.original')} · {invoice.related_document?.number}</Link>}
        {hasAttempts && attempts.error && <Failure error={attempts.error} retry={() => void attempts.refetch()} />}
        {hasAttempts && (!live || !attempts.error) && attempts.data && attempts.data.data.length > 0 && <Attempts company={company} attempts={attempts.data.data} livemode={invoice.livemode} />}
        {!live && <ApiSnippet method="GET" path={`/v1/invoices/${invoice.id}`} company={company} />}
        {!live && (invoice.number ? issue : draft) && <DiscardInvoice company={company} invoice={invoice} disabled={reopening} />}
      </div>
      <section className="invoice-content" aria-labelledby="document-title">
        <h2 id="document-title">{t('invoices.document.title')}</h2>
        <DocumentView document={invoice} />
      </section>
    </div>
  </div>;
}
