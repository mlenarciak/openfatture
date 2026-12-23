import { Link } from '@tanstack/react-router';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { useBilling } from './billing';
import type { Invoice } from './model';

export function QuoteOrigin({ invoice, company }: { invoice: Invoice; company: string }) {
  const { t } = useI18n();
  const { live } = useBilling(company);
  const { quotes } = useRights();
  const link = invoice.origin_quote;
  if (!link || live !== invoice.livemode) return null;
  return <aside className="next-step quote-origin">
    <strong>{t('quote.source')}</strong>
    {link.draft_review_hash !== invoice.review_hash && <p className="field-warning">{t('quote.edited')}</p>}
    {quotes && <Link to={live ? '/reale/preventivi/$id' : '/preventivi/$id'} params={{ id: link.id }} state={{ workspaceCompany: company }}>
      {t('quote.openSource')}
    </Link>}
  </aside>;
}
