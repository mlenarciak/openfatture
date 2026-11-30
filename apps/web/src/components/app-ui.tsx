// Shared building blocks of the workspace screens (formerly at the top of pages.tsx).
import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import { ArrowRight, FileText, X, XCircle } from 'lucide-react';
import type { Document as Invoice } from '@openfatture/domain';
import { getConfig, signIn } from '@/auth';
import { ApiError } from '@/api';
import { errorMessage, useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardContent, CardFooter, CardDescription } from '@/components/ui/card';
import { Field, FieldLabel, FieldError } from '@/components/ui/field';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Empty as EmptyState, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export const initials = (name: string) => name.split(' ').slice(0, 2).map(word => word[0]).join('').toUpperCase();

export function ErrorNotice({ error, retry }: { error: Error; retry?: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const expired = error instanceof ApiError && error.status === 401;
  return <Alert variant="destructive" className="error-notice"><XCircle /><AlertTitle>{expired ? t('common.sessionExpired') : t('common.loadFailed')}</AlertTitle><AlertDescription><p>{errorMessage(error, i18n)}</p>{expired && getConfig().auth.mode === 'cognito' ? <Button variant="outline" onClick={() => void signIn()}>{t('common.signInAgain')}<ArrowRight data-icon="inline-end" /></Button> : retry && <Button variant="outline" onClick={retry}>{t('common.retry')}<ArrowRight data-icon="inline-end" /></Button>}</AlertDescription></Alert>;
}

export function Loading() {
  const { t } = useI18n();
  return <div className="loading" role="status" aria-label={t('common.loadingWorkspace')}><div className="loading-skeleton"><Skeleton className="h-6 w-48" /><Skeleton className="h-4 w-64" /><div className="loading-cards">{[0, 1, 2].map(i => <Skeleton key={i} className="h-28 w-full" />)}</div><Skeleton className="h-56 w-full" /></div><span className="sr-only">{t('common.loadingWorkspaceEllipsis')}</span></div>;
}

export function Empty({ title, description }: { title: string; description: string }) {
  return <EmptyState className="empty-state"><EmptyHeader><EmptyMedia variant="icon"><FileText /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{description}</EmptyDescription></EmptyHeader></EmptyState>;
}

/** A document state as text in a badge: never colour alone (ux-benchmark §7.11 "Status"). */
export function Status({ status }: { status: Invoice['status'] }) {
  const { t } = useI18n();
  return <Badge variant={status === 'rejected' ? 'destructive' : status === 'draft' ? 'outline' : 'secondary'}>{t(`documentStatus.${status}`)}</Badge>;
}

export function PageHeader({ eyebrow, title, description, children }: { eyebrow: string; title: string; description: string; children?: ReactNode }) {
  return <div className="page-header"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div><div className="page-actions">{children}</div></div>;
}

export function Metric({ label, value, detail, icon, accent }: { label: string; value: string; detail: string; icon: ReactNode; accent?: boolean; warning?: boolean }) {
  return <Card className={cn('metric-card', accent && 'metric-featured')}><CardHeader className="metric-top"><CardDescription>{label}</CardDescription><span className="metric-icon">{icon}</span></CardHeader><CardContent><strong className="metric-value">{value}</strong></CardContent><CardFooter><span>{detail}</span></CardFooter></Card>;
}

export function Modal({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const { t } = useI18n();
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent showCloseButton={false} className={cn('modal', wide && 'wide')}><DialogHeader className="modal-heading"><div><DialogTitle>{title}</DialogTitle><DialogDescription>{subtitle ?? t('common.modalSubtitle')}</DialogDescription></div><Button variant="ghost" size="icon" aria-label={t('common.closeDialog')} onClick={onClose}><X data-icon="inline-start" /></Button></DialogHeader>{children}</DialogContent></Dialog>;
}

export function FormError({ error }: { error: Error | null }) { const i18n = useI18n(); return error ? <FieldError className="form-error">{errorMessage(error, i18n)}</FieldError> : null; }

export function FormField({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  const id = useId();
  const control = isValidElement(children) ? cloneElement(children as ReactElement<{ id?: string }>, { id }) : children;
  return <Field className={cn('form-field', className)}><FieldLabel htmlFor={id}>{label}</FieldLabel>{control}</Field>;
}
