import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Send, ShieldCheck } from 'lucide-react';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { CheckField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { errorMessage, LocalizedError, useI18n } from '@/i18n';
import { assertCurrent, useBilling } from './billing';
import { canConfirm, sameDecision, sameDocument, type DirectAction } from './direct-action';
import { deliveryRefs } from './delivery-links';
import { actionHeaders, type Invoice, type Preview } from './model';
import { euro } from './money';
import { DEFAULT_SERIES_CODE, useInvoiceSeries } from './series-query';
import { docLabel } from './vat-model';

/** A separate issuer reviews the existing draft without acquiring editing rights. Keep its exact revision
 * and the displayed register number. The dialog re-reads both the invoice and the grant before writing. */
export function DirectStored({ company, invoice }: { company: string; invoice: Invoice }) {
  const { t } = useI18n();
  const { session } = useBilling(company);
  const fiscal = session?.opened.fiscal;
  const [confirm, setConfirm] = useState<{ document: Invoice; next: string }>();
  const possible = !!fiscal && canConfirm(invoice, 'number', fiscal);
  const { series, selected } = useInvoiceSeries(company, invoice.date, invoice.series, possible && !invoice.number);
  const next = invoice.number ?? (series.isSuccess && series.fetchStatus === 'idle' ? selected?.next_number : undefined);
  if (!possible) return <p className="field-warning">{t(invoice.derivation_stale ? 'srl.recheck.stale' : 'direct.unavailable')}</p>;
  return <section className="next-step">
    <p>{t('liveTeam.stored')}</p>
    {series.error && <p role="alert">{t('common.loadFailed')} <Button type="button" onClick={() => void series.refetch()}>{t('common.retry')}</Button></p>}
    {!next && series.isSuccess && <p role="status">{t('direct.unavailable')}</p>}
    <Button disabled={!next} onClick={() => { if (next) setConfirm({ document: invoice, next }); }}>{t('invoices.editor.finalize')}</Button>
    {confirm && <DirectConfirm company={company} invoice={confirm.document} expected={invoice} next={confirm.next} action="number" onClose={() => setConfirm(undefined)} />}
  </section>;
}

export function DirectSend({ company, invoice }: { company: string; invoice: Invoice }) {
  const { t } = useI18n();
  const [confirm, setConfirm] = useState<Invoice>();
  const { session } = useBilling(company);
  const possible = canConfirm(invoice, 'send', session?.opened.fiscal);
  return <section className="next-step send-panel" aria-labelledby="direct-send">
    <h2 id="direct-send">{t(invoice.type === 'invoice' ? 'direct.sendTitle' : 'direct.noteSendTitle')}</h2>
    {!possible ? <p role="status">{t('direct.unavailable')}</p> : <>
      <p>{t('direct.ready')}</p>
      <div><Button onClick={() => setConfirm(invoice)}><ShieldCheck data-icon="inline-start" aria-hidden="true" />{t('direct.review')}</Button></div>
      {confirm && <DirectConfirm company={company} invoice={confirm} action="send" onClose={() => setConfirm(undefined)} />}
    </>}
  </section>;
}

/** Only this dialog numbers or submits a live document. Do not combine the two actions or retry writes. */
export function DirectConfirm({ company, invoice, action, expected, next, onClose }: {
  company: string; invoice: Invoice; action: DirectAction; expected?: Preview | Invoice; next?: string; onClose: () => void;
}) {
  const i18n = useI18n();
  const { t, date, locale } = i18n;
  const { session, api, keys, invoiceAt, check } = useBilling(company);
  const cache = useQueryClient();
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const amount = invoice.totals.document_total;
  const fiscal = session?.opened.fiscal;
  const corporate = fiscal?.profile.tax_regime === 'RF01';
  const number = invoice.number ?? next;
  const matches = (!corporate || !!number) && (action === 'send' || (!!expected &&
    ('id' in expected ? sameDecision(expected, invoice, 'number', fiscal) : sameDocument(expected, invoice))));
  const enabled = !!session && !!fiscal && matches && canConfirm(invoice, action, fiscal);
  const key = keys.invoice(company, invoice.id);
  const numbering = action === 'number';
  const held = numbering && !!invoice.number;
  const issuer = session?.opened.fiscal?.profile.identity;
  const name = issuer?.name.denomination || [issuer?.name.first_name, issuer?.name.last_name].join(' ');
  const party = invoice.customer_details;
  const tax = invoice.customer_tax_ids;
  async function approve() {
    if (!session || !enabled || !acknowledged || pending.current || failure) return;
    const control = pending.current = new AbortController();
    const signal = control.signal;
    setBusy(true);
    let writing = false;
    try {
      await cache.cancelQueries({ queryKey: key, exact: true });
      const path = { id: invoice.id };
      const [current] = await Promise.all([
        unwrap(api.GET('/v1/invoices/{id}', { params: { path }, signal })),
        assertCurrent(session, signal),
      ]);
      if (signal.aborted) return;
      if (!sameDecision(invoice, current, action, fiscal)) throw new LocalizedError('direct.changed');
      const params = { path, header: actionHeaders(invoice) };
      const body = { expected_total: amount, ...((corporate || 'grant' in session.opened) && {
        expected_review_hash: invoice.review_hash, expected_date: invoice.date, expected_number: number,
      }) };
      writing = true;
      if (numbering) {
        const numbered = invoiceAt(await unwrap(api.POST('/v1/invoices/{id}/finalize', { params, body, signal })), invoice.id);
        if (numbered.status !== 'finalized' || !numbered.number ||
            (corporate && (numbered.number !== number || numbered.review_hash !== invoice.review_hash || numbered.date !== invoice.date))) throw new LocalizedError('direct.uncertain');
        if (!signal.aborted) cache.setQueryData(key, numbered);
      } else {
        const queued = check(await unwrap(api.POST('/v1/invoices/{id}/send', { params, body, signal })));
        if (queued.invoice !== invoice.id || queued.status !== 'submitting') throw new LocalizedError('direct.uncertain');
        if (!signal.aborted) cache.setQueryData<Invoice>(key, saved => saved?.version === invoice.version ? { ...saved, status: queued.status } : saved);
      }
      if (!signal.aborted) onClose();
    } catch (error) {
      if (signal.aborted) return;
      const unknown = writing && (!(error instanceof V1ProblemError) || !error.status || error.status >= 500);
      setFailure(unknown ? t('direct.uncertain') : errorMessage(error, i18n));
      setBusy(false);
    } finally {
      if (numbering && corporate) void cache.invalidateQueries({ queryKey: keys.series(company) });
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      void cache.invalidateQueries({ queryKey: key, exact: true });
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="finalize-dialog direct-confirm" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{t(held ? 'invoices.finalize.title' : numbering ? (invoice.type === 'invoice' ? 'direct.numberTitle' : 'direct.noteNumberTitle') : (invoice.type === 'invoice' ? 'direct.sendTitle' : 'direct.noteSendTitle'))}</DialogTitle>
        <DialogDescription>{t(held ? 'invoices.explain.held' : numbering ? 'direct.numberNote' : invoice.type === 'invoice' ? 'direct.sendNote' : 'direct.noteSend')}</DialogDescription>
      </DialogHeader>
      <dl className="review-facts">
        <div><dt>{t('direct.issuer')}</dt><dd>{name} · {issuer?.vat_number}</dd></div>
        <div><dt>{t('invoices.document.customer')}</dt><dd>{'name' in party ? party.name : [party.first_name, party.last_name].join(' ')}
          {tax.vat ? ' · ' + tax.vat.country + tax.vat.id : null}{tax.tax_code ? ' · ' + tax.tax_code : null}</dd></div>
        <div><dt>{t('invoices.document.channel')}</dt><dd>{invoice.delivery.pec ?? invoice.delivery.recipient_code}</dd></div>
        {corporate && <div><dt>{t('invoices.document.type')}</dt><dd>{t(docLabel(invoice.document_type))} · {invoice.tax_regime}</dd></div>}
        {corporate && invoice.related_document && <div><dt>{t('srl.doc.original')}</dt>
          <dd>{invoice.related_document.number} · {date(invoice.related_document.date, 'long')} · {invoice.related_document.sdi_id}</dd></div>}
        {invoice.origin_deliveries && <div><dt>{t('assignments.reference')}</dt>
          <dd>{deliveryRefs(invoice.references?.delivery_notes).map(ref => ref.number).join(', ')}</dd></div>}
        <div><dt>{t('direct.numberDate')}</dt><dd>{number ?? t('direct.next')} · {date(invoice.date, 'long')}</dd></div>
        {corporate && <div><dt>{t('srl.series.current')}</dt><dd>{invoice.series ?? DEFAULT_SERIES_CODE}</dd></div>}
        <div><dt>{t('direct.total')}</dt><dd className="money">{euro(amount, locale)}</dd></div>
        {invoice.totals.amount_payable !== amount && <div>
          <dt>{t('invoices.totals.payable')}</dt><dd className="money">{euro(invoice.totals.amount_payable, locale)}</dd>
        </div>}
      </dl>
      {!enabled ? <p role="alert">{t(matches ? 'direct.unavailable' : 'direct.changed')}</p> :
        <CheckField checked={acknowledged} disabled={busy || !!failure} onChange={event => setAcknowledged(event.target.checked)}>
          {t(invoice.type === 'invoice' ? (numbering ? 'direct.numberApproval' : 'direct.sendApproval') : (numbering ? 'direct.noteNumberApproval' : 'direct.noteSendApproval'))}
        </CheckField>}
      {failure && <p role="alert" className="form-failure">{failure}</p>}
      <div className="dialog-actions">
        <Button variant="outline" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button disabled={!enabled || !acknowledged || busy || !!failure} onClick={() => void approve()}>
          {busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> :
            numbering ? <ShieldCheck data-icon="inline-start" aria-hidden="true" /> : <Send data-icon="inline-start" aria-hidden="true" />}
          {t(held ? 'invoices.finalize.only' : numbering ? 'direct.numberButton' : 'direct.sendButton')}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
