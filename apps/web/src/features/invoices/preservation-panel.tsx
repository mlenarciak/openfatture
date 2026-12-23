import { lazy, Suspense, useState } from 'react';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading } from '../access/shared';

const Preservation = lazy(() => import('./preservation'));

export function PreservationPanel({ company, source, digest }: { company: string; source?: string; digest?: string }) {
  const { t } = useI18n();
  const { history, invoices, received } = useRights();
  const [open, setOpen] = useState(false);
  if (!history || !invoices || !received) return null;
  return <details className="invoice-fold preservation-fold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t(source ? 'preservation.file' : 'preservation.title')}</summary>
    {open && <Suspense fallback={<Loading />}>
      <Preservation company={company} source={source} digest={digest} />
    </Suspense>}
  </details>;
}
