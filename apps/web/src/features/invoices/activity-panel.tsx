import { lazy, Suspense, useState } from 'react';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading } from '../access/shared';
import type { Invoice, Transmission } from './model';

const Activity = lazy(() => import('./activity'));

export function ActivityPanel({ company, source }: { company: string; source: { invoice: Invoice; attempts: Transmission[] | undefined } }) {
  const { t } = useI18n();
  const { communications } = useRights();
  const [open, setOpen] = useState(false);
  if (!communications) return null;
  return <details className="invoice-fold activity-fold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('activity.title')}</summary>
    {open && <Suspense fallback={<Loading />}>
      <Activity company={company} invoice={source.invoice} attempts={source.attempts} />
    </Suspense>}
  </details>;
}
