import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { markUnsaved } from '@/api';
import { unwrap } from '@/api/v1-client';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useReviewedWrite } from './commercial-workspace';
import { currentNote, type Selected } from './delivery-actions';
import { compatible, inspectPreview, inspectReservation, invalid, pick, selection, type Picked, type Plan, type Preview, type Reservation } from './delivery-billing-model';
import { Entry } from './delivery-history';
import { address, validReference, type Header } from './delivery-model';
import { Candidates, Quantities } from './delivery-select';
import { euro, formatAmount } from './money';
import { DocumentView } from './preview';
import { Failure, PageTitle } from './routes';

type Review = { plan: Plan; preview: Preview };
export default function Billing(props: Selected & { close: () => void }) {
  const { row, workspace, owner, close } = props;
  const { company, api, keys } = workspace;
  const { locale, t, date } = useI18n();
  const [start] = useState(() => pick(row, locale));
  const [picked, setPicked] = useState<Picked[]>([start]);
  const [reference, setReference] = useState('');
  const [review, setReview] = useState<Review>();
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<Reservation>();
  const { run, busy, failure } = useReviewedWrite();
  const cache = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const plan = selection(picked, reference.trim());
  const dirty = !result && (!!reference || picked.length > 1 || picked[0]!.lines.some((line, i) =>
    line.include !== start.lines[i]!.include || line.amount.value !== row.quantities[i]!.remaining));
  const leave = () => !dirty || window.confirm(t('invoices.editor.leave'));
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && !leave(), enableBeforeUnload: () => dirty });
  useEffect(() => { markUnsaved(dirty); return () => markUnsaved(false); }, [dirty]);
  useEffect(() => { root.current?.querySelector('h1')?.focus(); }, [review, result]);

  async function add(header: Header, signal: AbortSignal) {
    await workspace.operator(signal, owner);
    const next = await currentNote(workspace, header.id, signal);
    if (!compatible(row, next) || next.state_sha256 !== header.state_sha256 || picked.length >= 20 ||
        picked.some(s => s.note.id === header.id)) throw invalid();
    if (!signal.aborted) setPicked([...picked, pick(next, locale)]);
  }
  async function check(signal: AbortSignal) {
    if (!plan) return;
    await workspace.operator(signal, owner);
    const preview = await inspectPreview(await unwrap(api.POST('/v1/delivery_billings/preview', { body: plan, signal })), plan, picked, workspace);
    if (signal.aborted) return;
    setConfirmed(false);
    setReview({ plan, preview });
  }
  async function save(signal: AbortSignal) {
    if (!confirmed || !review || result) return;
    setConfirmed(false);
    await workspace.operator(signal, owner);
    const { preview } = review;
    // Keep an identical key, selection and review on retry. The server fences all DDTs together and
    // can return the prior reservation even when the previous response was lost after commit.
    const committed = await inspectReservation(await unwrap(api.POST('/v1/delivery_billings', {
      body: { ...review.plan, documents_checked: true, review_sha256: preview.review_sha256, expected_total: preview.document_total }, signal,
    })), workspace, row);
    if (committed.actor.type !== 'user' || committed.actor.id !== owner.subject || committed.review_sha256 !== preview.review_sha256) throw invalid();
    if (signal.aborted) return;
    setResult(committed);
    await Promise.all([keys.deliveries(company), keys.invoices(company)].map(queryKey => cache.invalidateQueries({ queryKey })));
  }

  const title = t(result ? 'deferred.saved' : review ? 'deferred.review' : 'deferred.start');
  const count = picked.reduce((sum, item) => sum + item.lines.filter(line => line.include).length, 0);
  return <div ref={root} className="trade-work join-ddt">
    <PageTitle text={title}>{title}</PageTitle>
    <p>{t('deferred.context', { name: row.buyer.name, vat: row.buyer.vat_number, month: date(row.details.date, 'monthYear') })}</p>
    {result ? <section className="trade-sheet">
      <p role="status">{t(result.release ? 'deferred.gone' : 'deferred.ready')}</p>
      <ul className="join-history"><Entry result={result} workspace={workspace} row={row} /></ul>
      <Button type="button" className="justify-self-start" variant="outline" onClick={close}>{t('deferred.return')}</Button>
    </section> : <form className="join-form" aria-label={title} onSubmit={event => {
      event.preventDefault();
      void run(review ? save : check);
    }}>
      <fieldset disabled={busy}>
        {review ? <>
          <section className="trade-sheet">
            <h2>{t('deferred.sources', { reference: review.plan.reference })}</h2>
            <p>{t('deferred.seller', { name: row.issuer.identity.name.denomination!, vat: row.issuer.identity.vat_number })}</p>
            <p>{address(row.issuer.seat)}</p>
            <p>{t('deferred.date', { date: date(review.preview.date, 'numeric') })}</p>
            {review.preview.notes.map((source, i) => <div key={source.id} className="join-assignment">
              <strong>{source.number} · {date(source.date, 'numeric')}</strong>
              {source.lines.map(item => {
                const unit = picked[i]!.note.details.lines[item.line - 1]!.unit;
                return <div key={item.line}>
                  <span>{t('deferred.map', { from: item.line, to: item.invoice_line, quantity: formatAmount(item.quantity, locale, 'quantity'), unit })}</span>
                  <span>{t('deferred.after', { quantity: formatAmount(item.remaining_after, locale, 'quantity'), unit })}</span>
                </div>;
              })}
            </div>)}
          </section>
          <section className="trade-sheet">
            <h2>{t('deferred.preview')}</h2>
            <DocumentView document={review.preview.document} />
            <p className="field-hint">{t('deferred.payment')}</p>
            <CheckField checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>
              {t('deferred.checked', { total: euro(review.preview.document_total, locale) })}
            </CheckField>
          </section>
        </> : <>
          <p>{t('deferred.intro')}</p>
          <div className="trade-sheet">
            <TextField name="billing_reference" label={t('deferred.reference')} autoComplete="off" maxLength={48} value={reference}
              hint={t('deferred.refHint')} error={reference && !validReference(reference.trim()) ? t('shipment.referenceError') : undefined}
              onChange={event => setReference(event.target.value)} />
          </div>
          {picked.map((entry, i) => <Quantities key={entry.note.id} entry={entry}
            replace={value => setPicked(picked.map((current, j) => i === j ? value : current))}
            remove={i ? () => setPicked(picked.filter((_, j) => j !== i)) : undefined} />)}
          <Candidates {...props} picked={picked} add={header => void run(signal => add(header, signal))} />
          <p role="status" className={count > 200 ? 'field-warning' : undefined}>
            {t('deferred.size', { notes: picked.length, lines: count })}
          </p>
        </>}
        {failure && <div><Failure error={failure} /><p className="field-hint">{t('deferred.recover')}</p></div>}
        <div className="trade-tools">
          <Button type="submit" disabled={busy || (review ? !confirmed : !plan)}>{t(busy ? 'ddt.pending' : review ? 'deferred.commit' : 'deferred.check')}</Button>
          {review && <Button type="button" variant="outline" onClick={() => { setReview(undefined); setConfirmed(false); }}>
            {t('deferred.change')}
          </Button>}
          <Button type="button" variant="outline" onClick={() => { if (leave()) close(); }}>{t('deferred.return')}</Button>
        </div>
      </fieldset>
    </form>}
  </div>;
}
