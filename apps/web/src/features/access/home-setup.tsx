import { Link } from '@tanstack/react-router';
import { ArrowRight, FlaskConical, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import type { Membership } from './rights';

export function DeveloperStep({ company }: { company: string }) {
  const { t } = useI18n();
  return <section className="next-step" aria-labelledby="first-sale-title">
    <h2 id="first-sale-title"><FlaskConical size={18} aria-hidden="true" />{t('firstStep.developer')}</h2>
    <p>{t('firstStep.commands')}</p>
    <div><Button asChild size="sm"><Link to="/sviluppatori" state={{ workspaceCompany: company, firstSale: true }}>
      {t('firstStep.open')}<ArrowRight data-icon="inline-end" aria-hidden="true" />
    </Link></Button></div>
  </section>;
}

/** Only use the membership already in this workspace. The owner chooses when to request live data. */
export function OwnerStep({ company }: { company: Membership }) {
  const { t } = useI18n();
  if (company.role !== 'owner' || company.sandbox_only || company.live_status === 'active') return null;
  return <section className="next-step" aria-labelledby="activation-title">
    <h2 id="activation-title"><ShieldCheck size={18} aria-hidden="true" />{t('firstStep.activation')}</h2>
    <p>{t(`firstStep.${company.live_status}`)}</p>
    <div><Button asChild size="sm" variant="outline"><Link to="/attivazione" state={{ workspaceCompany: company.id }}>
      {t('personalReview.entry')}<ArrowRight data-icon="inline-end" aria-hidden="true" />
    </Link></Button></div>
  </section>;
}
