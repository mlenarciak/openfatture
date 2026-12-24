import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { useRights } from '../access/rights';
import { useBilling } from './billing';
import { managedDelivery } from './delivery-links';
import type { Invoice } from './model';

export function DeliveryOrigin({ invoice, company }: { invoice: Invoice; company: string }) {
  const { t, date } = useI18n();
  const { api, live, keys } = useBilling(company);
  const { readBilling } = useRights();
  const [show, setShow] = useState(false);
  const origin = invoice.origin_deliveries;
  const valid = live === invoice.livemode && managedDelivery(invoice);
  const evidence = useQuery({
    queryKey: [...keys.deliveries(company), 'origin', invoice.id, invoice.version, origin?.id, origin?.review_sha256],
    enabled: valid && readBilling && show, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const { inspectLink } = await import('./delivery-billing-model');
      const value = await unwrap(api.GET('/v1/delivery_billings/{id}', { params: { path: { id: origin!.id } }, signal }));
      return inspectLink(value, { company, live }, invoice);
    },
  });
  if (!origin) return null;
  if (!valid) return <p className="form-failure" role="alert">{t('deferred.invalid')}</p>;
  return <aside className="next-step delivery-origin">
    <strong>{t('assignments.title')}</strong>
    <p>{t(invoice.status === 'voided' ? 'deferred.invoice_voided' : 'assignments.bound')}</p>
    {readBilling && <>
      <Button type="button" size="sm" variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>
        {t(show ? 'assignments.close' : 'assignments.verify')}
      </Button>
      {show && (evidence.isPending ? <p role="status">{t('assignments.loading')}</p>
        : evidence.error ? <p role="alert">{t('deferred.invalid')} <Button type="button" variant="outline"
          onClick={() => void evidence.refetch()}>{t('common.retry')}</Button></p>
          : <div><p>{t('assignments.checked', { reference: evidence.data.reference })}</p>
            <ul>{evidence.data.notes.map(source => <li key={source.id}>
              <Link to={live ? '/reale/ddt/$id' : '/ddt/$id'} params={{ id: source.id }} state={{ workspaceCompany: company }}>
                {source.number} · {date(source.date, 'numeric')}
              </Link>
            </li>)}</ul>
          </div>)}
    </>}
  </aside>;
}
