import { lazy, Suspense, useState } from 'react';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading } from '../access/shared';
import type { Source } from './customer-notices-model';

const Contacts = lazy(() => import('./customer-notices'));

export function ContactPanel({ company, invoice }: { company: string; invoice: Source }) {
  const { t } = useI18n();
  const { communications } = useRights();
  const [open, setOpen] = useState(false);
  if (!communications) return null;
  return <details className="invoice-fold contact-fold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('mcContact.title')}</summary>
    {open && <Suspense fallback={<Loading />}>
      <Contacts company={company} invoice={invoice} />
    </Suspense>}
  </details>;
}
