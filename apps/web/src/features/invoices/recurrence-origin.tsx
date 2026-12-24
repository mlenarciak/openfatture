import { Link } from '@tanstack/react-router';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { useBilling } from './billing';
import type { Invoice } from './model';

export function RecurrenceOrigin({ invoice, company }: { invoice: Invoice; company: string }) {
  const { t } = useI18n();
  const { live } = useBilling(company);
  const { recurring } = useRights();
  const link = invoice.origin_recurrence;
  if (!link || live !== invoice.livemode) return null;
  return <aside className="next-step quote-origin">
    <strong>{t('recurring.provenance', { cycle: link.cycle })}</strong>
    {link.draft_review_hash !== invoice.review_hash && <p className="field-warning">{t('recurring.edited')}</p>}
    {recurring && <Link to={live ? '/reale/fatture/ricorrenti/$id' : '/fatture/ricorrenti/$id'} params={{ id: link.id }} state={{ workspaceCompany: company }}>
      {t('recurring.openPlan')}
    </Link>}
  </aside>;
}
