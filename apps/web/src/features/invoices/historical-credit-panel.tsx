import { lazy, Suspense, useState } from 'react';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading } from '../access/shared';

const Review = lazy(() => import('./historical-credit'));

export function HistoricalPanel({ company, source, digest, linked = false }: {
  company: string; source: string; digest: string; linked?: boolean;
}) {
  const { t } = useI18n();
  const { history, invoices } = useRights();
  const [open, setOpen] = useState(false);
  if (!history || !invoices) return null;
  return <details className="invoice-fold preservation-fold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t(linked ? 'historical.origin' : 'historical.title')}</summary>
    {open && <Suspense fallback={<Loading />}>
      <Review company={company} source={source} digest={digest} linked={linked} />
    </Suspense>}
  </details>;
}
