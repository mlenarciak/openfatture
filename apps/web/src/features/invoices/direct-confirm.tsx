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
import { ifMatch, type Invoice, type Preview } from './model';
import { euro } from './money';
import './direct.css';

export function DirectSend({ company, invoice }: { company: string; invoice: Invoice }) {
  const { t } = useI18n();
  const [confirm, setConfirm] = useState<Invoice>();
  const possible = canConfirm(invoice, 'send');
  return <section className="next-step send-panel" aria-labelledby="direct-send">
    <h2 id="direct-send">{t('direct.sendTitle')}</h2>
    {!possible ? <p role="status">{t('direct.unavailable')}</p> : <>
      <p>{t('direct.ready')}</p>
      <div><Button onClick={() => setConfirm(invoice)}><ShieldCheck data-icon="inline-start" aria-hidden="true" />{t('direct.review')}</Button></div>
      {confirm && <DirectConfirm company={company} invoice={confirm} action="send" onClose={() => setConfirm(undefined)} />}
    </>}
  </section>;
}

/** Only this dialog numbers or submits a live document. Do not combine the two actions or retry writes. */
export function DirectConfirm({ company, invoice, action, expected, onClose }: {
  company: string; invoice: Invoice; action: DirectAction; expected?: Preview; onClose: () => void;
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
  const matches = action === 'send' || (!!expected && sameDocument(expected, invoice));
  const enabled = !!session && matches && canConfirm(invoice, action);
  const key = keys.invoice(company, invoice.id);
  const numbering = action === 'number';
  const held = numbering && !!invoice.number;
  const issuer = session?.opened.fiscal.profile.identity;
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
      if (!sameDecision(invoice, current, action)) throw new LocalizedError('direct.changed');
      const params = { path, header: ifMatch(invoice.version) };
      const body = { expected_total: amount };
      writing = true;
      if (numbering) {
        const numbered = invoiceAt(await unwrap(api.POST('/v1/invoices/{id}/finalize', { params, body, signal })), invoice.id);
        if (numbered.status !== 'finalized' || !numbered.number) throw new LocalizedError('direct.uncertain');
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
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      void cache.invalidateQueries({ queryKey: key, exact: true });
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="finalize-dialog direct-confirm" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{t(held ? 'invoices.finalize.title' : numbering ? 'direct.numberTitle' : 'direct.sendTitle')}</DialogTitle>
        <DialogDescription>{t(held ? 'invoices.explain.held' : numbering ? 'direct.numberNote' : 'direct.sendNote')}</DialogDescription>
      </DialogHeader>
      <dl className="review-facts">
        <div><dt>{t('direct.issuer')}</dt><dd>{name} · {issuer?.vat_number}</dd></div>
        <div><dt>{t('invoices.document.customer')}</dt><dd>{'name' in party ? party.name : [party.first_name, party.last_name].join(' ')}
          {tax.vat ? ' · ' + tax.vat.country + tax.vat.id : null}{tax.tax_code ? ' · ' + tax.tax_code : null}</dd></div>
        <div><dt>{t('invoices.document.channel')}</dt><dd>{invoice.delivery.pec ?? invoice.delivery.recipient_code}</dd></div>
        <div><dt>{t('direct.numberDate')}</dt><dd>{invoice.number ?? t('direct.next')} · {date(invoice.date, 'long')}</dd></div>
        <div><dt>{t('direct.total')}</dt><dd className="money">{euro(amount, locale)}</dd></div>
        {invoice.totals.amount_payable !== amount && <div>
          <dt>{t('invoices.totals.payable')}</dt><dd className="money">{euro(invoice.totals.amount_payable, locale)}</dd>
        </div>}
      </dl>
      {!enabled ? <p role="alert">{t(matches ? 'direct.unavailable' : 'direct.changed')}</p> :
        <CheckField checked={acknowledged} disabled={busy || !!failure} onChange={event => setAcknowledged(event.target.checked)}>
          {t(numbering ? 'direct.numberApproval' : 'direct.sendApproval')}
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
