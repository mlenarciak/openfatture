import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import { errorMessage, getI18n, INTL_LOCALE, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useDeadline } from './access-clock';
import type { Grant } from './rights';

export function Time({ value }: { value: string }) {
  const { locale } = useI18n();
  return <time dateTime={value} title={value}>{new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    dateStyle: 'medium', timeStyle: 'short', timeZone: ROME_TIME_ZONE,
  }).format(new Date(value))}</time>;
}

export function TermStamp({ value, kind: label }: { value: string; kind?: 'previous' | 'join' }) {
  const { t, locale } = useI18n();
  const expired = Date.parse(value) <= useDeadline([value]);
  const key = label ?? (expired ? 'ended' : 'ends');
  return <span className={expired && !label ? 'field-warning' : 'field-hint'} data-term={key}>
    {t(`teamTerm.${key}`)} <time dateTime={value} title={value}>{new Intl.DateTimeFormat(INTL_LOCALE[locale], {
      dateStyle: 'medium', timeStyle: 'long', timeZone: ROME_TIME_ZONE,
    }).format(new Date(value))}</time> · {t('teamTerm.zone')}
  </span>;
}

export function Header({ title, description, children }: { title: string; description: ReactNode; children?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · OpenFatture`;
    return () => { document.title = getI18n().t('meta.title'); };
  }, [title]);
  useEffect(() => { heading.current?.focus(); }, []);
  return <div className="access-heading">
    <div className="page-heading"><h1 tabIndex={-1} ref={heading}>{title}</h1>{children}</div>
    <p className="onboarding-lead">{description}</p>
  </div>;
}

export function Denied({ missing = false }: { missing?: boolean }) {
  const { t } = useI18n();
  return <section className="grid gap-4">
    <Header title={t('access.noAccess')} description={t(missing ? 'access.companyGone' : 'access.restricted')} />
    <Link className="add-company" to="/studio">{t('access.studio')} <ArrowRight size={16} aria-hidden="true" /></Link>
  </section>;
}

export function GrantLabel({ grant }: { grant: Grant }) {
  const { t } = useI18n();
  return <div className="grant-label"><Badge variant={grant.role === 'owner' ? 'default' : 'secondary'}>{t(`access.roles.${grant.role}`)}</Badge>
    {grant.scopes?.map(scope => {
      if (scope === 'invoice_submissions:read') return <span key={scope} title={scope}>{t('files.permission')}</span>;
      if (scope === 'transmissions:write') return <span key={scope} title={scope}>{t('exceptions.permission')}</span>;
      if (scope === 'events:read') return <span key={scope} title={scope}>{t('access.eventRead')}</span>;
      if (scope === 'delivery_notes:read' || scope === 'delivery_notes:write' || scope === 'delivery_notes:issue') {
        return <span key={scope} title={scope}>{t(scope === 'delivery_notes:issue' ? 'transportAccess.issue' : scope === 'delivery_notes:read' ? 'transportAccess.read' : 'transportAccess.write')}</span>;
      }
      if (scope === 'self_invoices:read' || scope === 'self_invoices:write') {
        return <span key={scope} title={scope}>{t(scope === 'self_invoices:read' ? 'foreignAccess.read' : 'foreignAccess.write')}</span>;
      }
      if (scope === 'recurring_invoices:read' || scope === 'recurring_invoices:write') {
        return <span key={scope} title={scope}>{t(scope === 'recurring_invoices:read' ? 'recurringAccess.read' : 'recurringAccess.write')}</span>;
      }
      if (scope === 'quotes:read' || scope === 'quotes:write' || scope === 'quotes:decide') {
        return <span key={scope} title={scope}>{t(scope === 'quotes:decide' ? 'quoteAccess.decide' : scope === 'quotes:read' ? 'quoteAccess.read' : 'quoteAccess.write')}</span>;
      }
      if (scope === 'statements:read' || scope === 'statements:write') return <span key={scope} title={scope}>{t(scope === 'statements:read' ? 'statementAccess.read' : 'statementAccess.write')}</span>;
      if (scope === 'communications:read' || scope === 'communications:write') return <span key={scope} title={scope}>{t(scope === 'communications:read' ? 'messageAccess.read' : 'messageAccess.write')}</span>;
      if (scope === 'collections:read' || scope === 'collections:write') return <span key={scope} title={scope}>{t(scope === 'collections:read' ? 'cash.permission' : 'cash.write')}</span>;
      if (scope === 'received_invoices:review') return <span key={scope} title={scope}>{t('purchases.permission')}</span>;
      if (scope === 'received_invoices:read') return <span key={scope} title={scope}>{t('access.resources.received')}</span>;
      const [resource, action] = scope.split(':') as ['company' | 'invoices' | 'customers' | 'products', 'read' | 'write' | 'issue' | 'send'];
      return <span key={scope} title={scope}>{action === 'issue' || action === 'send' ? t(`access.permissions.${action}`)
        : `${t(`access.resources.${resource}`)} · ${t(resource === 'invoices' && action === 'write' ? 'access.permissions.draft' : `access.permissions.${action}`)}`}</span>;
    })}
    {grant.access_expires_at && <TermStamp value={grant.access_expires_at} />}
  </div>;
}

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  const i18n = useI18n();
  return <div role="alert" className="form-failure"><p>{errorMessage(error, i18n)}</p>
    {retry && <Button variant="outline" type="button" size="sm" onClick={retry}>{i18n.t('common.retry')}</Button>}
  </div>;
}

export function Loading() {
  const { t } = useI18n();
  return <p role="status" className="signed-in-status"><LoaderCircle className="spin" aria-hidden="true" /> {t('common.loadingWorkspaceEllipsis')}</p>;
}
