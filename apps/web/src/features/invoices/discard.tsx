import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Trash2 } from 'lucide-react';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { errorMessage, useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { ifMatch, keys, type Invoice } from './model';
import { useRights } from '../access/rights';
import { euro } from './money';

/** A draft can be deleted only before it has a number. The server decides whether a held number is the last one. */
export function DiscardInvoice({ company, invoice, disabled }: { company: string; invoice: Invoice; disabled?: boolean }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [snapshot, setSnapshot] = useState<Invoice>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const { writeDelivery } = useRights();
  if ((invoice.origin_deliveries && !writeDelivery) || invoice.livemode || invoice.sdi || invoice.exported_at || !['draft', 'finalized'].includes(invoice.status)) return null;
  const release = !!invoice.number;
  const action = t(release ? 'invoices.tools.void' : 'invoices.tools.delete');
  async function confirm() {
    if (!snapshot || busy || disabled) return;
    setBusy(true);
    const params = { path: { id: snapshot.id }, header: ifMatch(snapshot.version) };
    const key = keys.invoice(company, snapshot.id);
    try {
      if (snapshot.number) {
        const updated = await unwrap(boundV1(company, 'test').POST('/v1/invoices/{id}/void', { params }));
        cache.setQueryData(key, updated);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.invoice-workspace h1')?.focus());
      } else {
        await unwrap(boundV1(company, 'test').DELETE('/v1/invoices/{id}', { params }));
        await navigate({ to: '/fatture', replace: true });
        cache.removeQueries({ queryKey: key });
      }
      if (snapshot.origin_deliveries) void cache.invalidateQueries({ queryKey: keys.deliveries(company) });
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
    } catch (error) {
      setFailure(error instanceof V1ProblemError && error.code === 'void_not_highest' ? t('invoices.tools.notLast') : errorMessage(error, i18n));
      if (error instanceof V1ProblemError && error.status === 412) void cache.invalidateQueries({ queryKey: key, exact: true });
    } finally { setBusy(false); }
  }
  const customer = invoice.customer_details;
  return <div className="discard-invoice">
    <Dialog open={!!snapshot} onOpenChange={open => { if (!busy) { setSnapshot(open ? invoice : undefined); setFailure(''); } }}>
      <DialogTrigger asChild><Button type="button" size="sm" variant="ghost" disabled={disabled}><Trash2 data-icon="inline-start" aria-hidden="true" />{action}</Button></DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{action}</DialogTitle>
          <DialogDescription>{t(release ? 'invoices.tools.voidDescription' : 'invoices.tools.deleteDescription', { number: invoice.number ?? '' })}</DialogDescription>
        </DialogHeader>
        {invoice.origin_deliveries && <p>{t('assignments.release')}</p>}
        <p className="test-strip">{'name' in customer ? customer.name : customer.first_name + ' ' + customer.last_name} · {euro(invoice.totals.document_total, locale)}</p>
        {failure && <p className="form-failure" role="alert">{failure}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setSnapshot(undefined)}>{t('common.cancel')}</Button>
          <Button type="button" variant="destructive" disabled={busy || disabled || !!failure} onClick={() => void confirm()}>
            {busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {disabled && <p className="field-hint">{t('invoices.tools.saveFirst')}</p>}
  </div>;
}
