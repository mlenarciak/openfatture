import { lazy, Suspense, useState } from 'react';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import type { Payment } from './payment-form';
import { Loading } from '../access/shared';

const Trace = lazy(() => import('./statement-payment'));
const Statements = lazy(() => import('./statements'));

export function StatementPanel({ company }: { company: string }) {
  const { t } = useI18n();
  const { statements } = useRights();
  const [open, setOpen] = useState(false);
  if (!statements) return null;
  return <details className="period-fold statement-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('bank.name')}</summary>
    {open && <Suspense fallback={<Loading />}><Statements company={company} /></Suspense>}
  </details>;
}

export function PaymentTrace({ payment }: { payment: Payment }) {
  const { t } = useI18n();
  const { statements } = useRights();
  const [open, setOpen] = useState(false);
  if (!statements) return null;
  return <details className="payment-trace" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('match.fromPayment')}</summary>
    {open && <Suspense fallback={<Loading />}><Trace key={payment.id} payment={payment} /></Suspense>}
  </details>;
}
