/**
 * Finalizing and sending (plan §2.1.4 "Numbering", §2.2 send, §3.8; PR-35's API): the "va inviata" explanation before
 * a number is taken, `POST …/finalize` or `POST …/send` with `finalize: true`, and in test mode the outcome the
 * simulated SdI gives (`test_scenario`). These controls use the test client. Production dispatch is a
 * separate, verified company workflow on the hosted API.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, LoaderCircle, Send } from 'lucide-react';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { errorMessage, useI18n } from '@/i18n';
import { useInvoiceSeries } from './series-query';
import { useRights } from '../access/rights';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChoiceField } from '@/components/form-fields';
import { ApiSnippet } from './api-snippet';
import { TestBadge } from './invoice-page';
import { actionHeaders, keys, type Invoice } from './model';
import { euro } from './money';

const RECEIPTS = ['RC', 'MC', 'NS'] as const;
type Receipt = (typeof RECEIPTS)[number];
const OUTCOMES = ['auto', ...RECEIPTS, 'TF', 'delayed'] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** The SdI error of a simulated rejection: the customer's partita IVA is not in the tax registry, a common real one. */
export const SAMPLE_REJECTION = '00305';
export function scenarioOf(outcome: Outcome) {
  if (outcome === 'auto') return undefined;
  if (outcome === 'delayed') return { outcome: 'RC' as const, delay: 'PT2H' };
  return outcome === 'NS' ? { outcome, errors: [SAMPLE_REJECTION] } : { outcome };
}
/** The send: with `finalize`, the total the user saw, which the API checks before it takes a number (`expected_total`). */
type Expected = { expected_total: string; expected_number?: string; expected_date?: string; expected_review_hash?: string };
const sendBody = (outcome: Outcome, finalize: boolean, expected?: Expected) => {
  const test_scenario = scenarioOf(outcome);
  return { ...(finalize ? { finalize: true } : {}), ...expected, ...(test_scenario ? { test_scenario } : {}) };
};

/** The outcome the simulated SdI gives this send (test mode only). */
function OutcomeChoice({ value, onChange }: { value: Outcome; onChange: (value: Outcome) => void }) {
  const { t } = useI18n();
  return <ChoiceField name="test_outcome" legend={t('invoices.send.outcome.legend')} hint={t('invoices.send.outcome.hint')} value={value} onChange={onChange}
    options={OUTCOMES.map(outcome => ({ value: outcome, label: t(`invoices.send.outcome.${outcome}.label`), description: t(`invoices.send.outcome.${outcome}.description`, { code: SAMPLE_REJECTION }) }))} />;
}

/**
 * A refusal as a list: the API's items (finalize's errors) or its message. A total that is no longer the one shown
 * (`total_mismatch`) says so first: nothing was numbered, and the API's item gives the total it computed and its parts.
 */
function Refusal({ error }: { error: unknown }) {
  const i18n = useI18n();
  const items = error instanceof V1ProblemError ? error.problem.errors ?? [] : [];
  const mismatch = items.some(item => item.code === 'total_mismatch');
  return <div className="form-failure" role="alert"><p>{mismatch ? i18n.t('invoices.finalize.mismatch') : errorMessage(error, i18n)}</p>{items.length > 0 && <ul>{items.map((item, index) => <li key={index}>{item.sdi_code ? `${item.sdi_code}: ` : ''}{item.detail}</li>)}</ul>}</div>;
}

const changedReview = (error: unknown) => error instanceof V1ProblemError && error.status === 422 &&
  error.problem.errors?.some(item => ['invoice.review_changed', 'numbering.date_mismatch', 'total_mismatch'].includes(item.code));

function useSend(company: string, invoice: Invoice, expected?: Expected) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState<'finalize' | 'send'>();
  const [failure, setFailure] = useState<unknown>();
  const key = keys.invoice(company, invoice.id);
  async function run(kind: 'finalize' | 'send', outcome: Outcome, finalize = invoice.status === 'draft') {
    setBusy(kind); setFailure(undefined);
    const params = { path: { id: invoice.id }, header: actionHeaders(invoice) };
    try {
      if (kind === 'finalize') cache.setQueryData(key, await unwrap(boundV1(company, 'test').POST('/v1/invoices/{id}/finalize', { params, ...(expected ? { body: expected } : {}) })));
      else {
        // The send answers the status and the new attempt only (`invoices:send` reads nothing): the page shows that
        // status at once, then reads the invoice (a failed read is the page's to retry, not a failed send).
        const queued = await unwrap(boundV1(company, 'test').POST('/v1/invoices/{id}/send', { params, body: sendBody(outcome, finalize, expected) }));
        cache.setQueryData<Invoice>(key, current => (current ? { ...current, status: queued.status } : current));
        void cache.invalidateQueries({ queryKey: key, exact: true });
      }
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      if (finalize) void cache.invalidateQueries({ queryKey: keys.series(company) });
      // The view changes under the button: the page's title takes the focus.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.invoice-workspace h1')?.focus());
    } catch (error) {
      // A lost response can follow a committed send. Read first, never replay the write automatically.
      if (expected?.expected_review_hash && changedReview(error)) {
        void cache.invalidateQueries({ queryKey: keys.previews(company) });
        void cache.invalidateQueries({ queryKey: keys.profile(company) });
        await cache.invalidateQueries({ queryKey: key, exact: true });
      } else if (error instanceof V1ProblemError && ([0, 409, 412].includes(error.status) || error.status >= 500)) {
        void cache.invalidateQueries({ queryKey: keys.lists(company) });
        await cache.invalidateQueries({ queryKey: key, exact: true });
      }
      if (expected?.expected_number) void cache.invalidateQueries({ queryKey: keys.series(company) });
      setFailure(error); setBusy(undefined);
    }
  }
  return { busy, failure, run };
}

/**
 * Before a number is taken (§2.1.4 "Numbering"): once finalized, the invoice must be sent, because its number cannot
 * be released after later ones. A reopened rejected invoice keeps its number and date (Circ. AdE 13/E/2018 §1.6).
 */
/** `expected`: the document total of the preview the user saw; the API refuses a different one before numbering. */
export function FinalizeDialog({ company, invoice, expected, expectedNumber, expectedDate, expectedHash, onClose }: {
  company: string; invoice: Invoice; expected?: string; expectedNumber?: string; expectedDate?: string; expectedHash?: string; onClose: () => void;
}) {
  const { send } = useRights();
  const [outcome, setOutcome] = useState<Outcome>('auto');
  // The total is fixed when the dialog opens: what the user reads is what the API checks. Without a preview, the saved one.
  const [total] = useState(() => expected ?? invoice.totals.document_total);
  // A reviewer without draft access can also finalize from the detail page. Resolve the register there too.
  const guarded = !invoice.livemode && invoice.tax_regime !== 'RF19';
  // Keep the reviewed date, even if midnight in Rome passes while the reviewer has the draft open.
  const [documentDate] = useState(() => expectedDate ?? invoice.date);
  const { series, selected } = useInvoiceSeries(company, documentDate, invoice.series, guarded && !expectedNumber && !invoice.number);
  const number = guarded ? invoice.number ?? expectedNumber ?? (series.isSuccess && series.fetchStatus === 'idle' ? selected?.next_number ?? undefined : undefined) : undefined;
  // Bind the preview, including VAT, bollo and the buyer, even when the gross total is unchanged.
  const [hash] = useState(() => expectedHash ?? invoice.review_hash);
  const { busy, failure, run } = useSend(company, invoice, { expected_total: total, expected_number: number,
    expected_date: guarded ? documentDate : undefined, expected_review_hash: guarded ? hash : undefined });
  const blocked = busy !== undefined || (guarded && (!number || !hash || changedReview(failure)));
  const { t, date, locale } = useI18n();
  // Sent before and rejected (it has an SdI identifier), or never arrived: corrected under its number and date.
  // Reopened before any send: it keeps its number.
  const again = invoice.sdi !== null;
  const facts = [
    again ? t(invoice.sdi?.sdi_id != null ? 'invoices.finalize.held' : 'invoices.finalize.heldFailed', { number: invoice.number ?? '', date: date(documentDate, 'long') })
      : invoice.number !== null ? t('invoices.finalize.heldNumber', { number: invoice.number, date: date(documentDate, 'long') })
        : invoice.date_source === 'today' ? t('invoices.finalize.numberToday', { date: date(documentDate, 'long') }) : t('invoices.finalize.number', { date: date(documentDate, 'long') }),
    ...(number && !invoice.number ? [t('srl.series.confirm', { number })] : []),
    t(expected ? 'invoices.finalize.total' : 'invoices.finalize.totalSaved', { total: euro(total, locale) }),
    t('invoices.finalize.mustSend'),
  ];
  const title = invoice.livemode ? (again ? 'invoices.finalize.againTitle' : 'invoices.finalize.title') : again ? 'invoices.finalize.againTitleTest' : 'invoices.finalize.titleTest';
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="finalize-dialog" aria-describedby="finalize-lead finalize-mode finalize-facts">
      <DialogHeader><DialogTitle>{t(title)}</DialogTitle><DialogDescription id="finalize-lead">{t('invoices.finalize.lead')}</DialogDescription></DialogHeader>
      <p id="finalize-mode" className={invoice.livemode ? 'field-hint' : 'test-strip'}>{!invoice.livemode && <FlaskConical size={16} aria-hidden="true" />}{t(invoice.livemode ? 'invoices.finalize.live' : 'invoices.finalize.test')}</p>
      <ul id="finalize-facts" className="finalize-facts">{facts.map(fact => <li key={fact}>{fact}</li>)}</ul>
      {send && !invoice.livemode && <OutcomeChoice value={outcome} onChange={setOutcome} />}
      {guarded && !number && (series.error ? <Refusal error={series.error} /> : <p role="status">{t(series.isPending || series.isFetching ? 'invoices.loading' : 'srl.series.none')}</p>)}
      {failure !== undefined && <Refusal error={failure} />}
      <div className="dialog-actions">
        <Button variant="outline" onClick={onClose} disabled={busy !== undefined}>{t('common.cancel')}</Button>
        <Button variant="outline" onClick={() => void run('finalize', outcome)} disabled={blocked}>{busy === 'finalize' && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t('invoices.finalize.only')}</Button>
        {send && <Button onClick={() => void run('send', outcome, true)} disabled={blocked || invoice.livemode}>{busy === 'send' ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Send data-icon="inline-start" aria-hidden="true" />}{t(again ? 'invoices.finalize.sendAgain' : 'invoices.finalize.andSend')}</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}

/** Answer an existing test attempt. A 202 queues a receipt. Only the next read can say what happened. */
export function ReceiptPanel({ company, invoice }: { company: string; invoice: Invoice }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [type, setType] = useState<Receipt>('RC');
  const body = type === 'NS' ? { type, errors: [SAMPLE_REJECTION] } : { type };
  const notification = useMutation({
    mutationFn: () => unwrap(boundV1(company, 'test').POST('/v1/test_helpers/invoices/{id}/sdi_notifications', { params: { path: { id: invoice.id } }, body })),
    retry: false,
    onSettled: async () => {
      // The scheduled receipt may also have arrived in the meantime, even when the helper returns 409.
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      await cache.invalidateQueries({ queryKey: keys.invoice(company, invoice.id), exact: true });
    },
  });
  return <section className="next-step send-panel" aria-labelledby="receipt-title">
    <h2 id="receipt-title">{t('invoices.receipt.title')} <TestBadge /></h2>
    {notification.isSuccess ? <p role="status">{t('invoices.receipt.queued')}</p> : <>
      <fieldset disabled={notification.isPending}>
        <ChoiceField<Receipt> name="test_receipt" legend={t('invoices.send.outcome.legend')} hint={t('invoices.receipt.hint')} value={type} onChange={setType}
          options={RECEIPTS.map(value => ({ value, label: t(`invoices.send.outcome.${value}.label`), description: t(`invoices.send.outcome.${value}.description`, { code: SAMPLE_REJECTION }) }))} />
      </fieldset>
      {notification.error && <Refusal error={notification.error} />}
      <div><Button onClick={() => notification.mutate()} disabled={notification.isPending}>{notification.isPending && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t('invoices.receipt.action')}</Button></div>
      <ApiSnippet method="POST" path={`/v1/test_helpers/invoices/${invoice.id}/sdi_notifications`} company={company} body={body} />
    </>}
  </section>;
}

/** Sending a finalized invoice, or again after a transmission failure. */
export function SendPanel({ company, invoice }: { company: string; invoice: Invoice }) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome>('auto');
  const expected = invoice.number && !invoice.livemode && invoice.tax_regime !== 'RF19'
    ? { expected_number: invoice.number, expected_date: invoice.date, expected_total: invoice.totals.document_total, expected_review_hash: invoice.review_hash }
    : undefined;
  const { busy, failure, run } = useSend(company, invoice, expected);
  const again = invoice.status === 'transmission_failed';
  return <section className="next-step send-panel" aria-labelledby="send-title">
    <h2 id="send-title">{t(again ? 'invoices.send.againTitle' : 'invoices.send.title')} {!invoice.livemode && <TestBadge />}</h2>
    <p>{t(invoice.livemode ? 'invoices.send.live' : 'invoices.send.lead')}</p>
    {!invoice.livemode && <OutcomeChoice value={outcome} onChange={setOutcome} />}
    {failure !== undefined && <Refusal error={failure} />}
    <div><Button onClick={() => void run('send', outcome)} disabled={busy !== undefined || invoice.livemode}>{busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Send data-icon="inline-start" aria-hidden="true" />}{t(again ? 'invoices.send.againButton' : 'invoices.send.button')}</Button></div>
    <ApiSnippet method="POST" path={`/v1/invoices/${invoice.id}/send`} headers={actionHeaders(invoice)} body={sendBody(outcome, false, expected)} company={company} />
  </section>;
}
