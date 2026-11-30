import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, CalendarDays, Clock3, FileText, Plus, Sparkles, Wallet, Zap } from 'lucide-react';
import { todayInRome, type Dashboard, type DashboardActivity, type Document as Invoice } from '@openfatture/domain';
import { isPublicDemo } from '@/auth';
import { request } from '@/api';
import { useI18n, type I18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, ErrorNotice, Loading, Metric, PageHeader } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';
import { DocumentTable } from '@/features/documents/document-table';

function DueItem({ invoice }: { invoice: Invoice }) {
  const { openDocument } = useWorkspace();
  const { t, date, day, money } = useI18n();
  const overdue = invoice.dueDate < todayInRome();
  return <Button className="due-item" onClick={() => openDocument(invoice)} variant="ghost"><span className={cn('due-date', overdue && 'overdue')}><strong>{day(invoice.dueDate)}</strong><span>{date(invoice.dueDate, 'month')}</span></span><span className="due-client"><strong>{invoice.clientName}</strong><small>{invoice.number} {overdue && t('common.overdueSuffix')}</small></span><strong className="due-amount">{money(invoice.totalCents - invoice.paidCents)}</strong></Button>;
}

/**
 * An activity entry in the page's language. The browser demo writes its own entries in that language. The legacy
 * `/api` sends a fixed Italian `label` plus structured fields, from which the entry is written here; an entry without
 * them (an older API) keeps its Italian label, marked `lang="it"` (WCAG 3.1.2).
 */
export function activityText(item: DashboardActivity, t: I18n['t'], demo = isPublicDemo()): { text: string; lang?: 'it' } {
  if (demo) return { text: item.label };
  if (item.type === 'bulk') return { text: t('overview.activity.bulk') };
  if (item.type === 'payment' && item.number) return { text: t('overview.activity.payment', { number: item.number }) };
  if (item.type === 'document' && item.number && item.clientName) return { text: t(item.status === 'draft' ? 'overview.activity.draftCreated' : 'overview.activity.document', { number: item.number, client: item.clientName }) };
  return { text: item.label, lang: 'it' };
}

function ActivityItem({ item }: { item: DashboardActivity }) {
  const { t, date } = useI18n();
  const { text, lang } = activityText(item, t);
  return <div className="activity-item"><span className={cn('activity-icon', item.type)}>{item.type === 'payment' ? <ArrowDownLeft size={15} /> : item.type === 'bulk' ? <Zap size={15} /> : <FileText size={15} />}</span><div><p lang={lang}>{text}</p><span>{date(item.date)}</span></div></div>;
}

export function Overview() {
  const dashboard = useQuery({ queryKey: ['dashboard'], queryFn: () => request<Dashboard>('/api/dashboard') });
  const { newInvoice, company } = useWorkspace();
  const { t, date, money, compactMoney } = useI18n();
  const [months, setMonths] = useState(6);
  if (dashboard.isPending) return <Loading />;
  if (dashboard.error) return <ErrorNotice error={dashboard.error} retry={() => void dashboard.refetch()} />;
  const { metrics, monthly, recentDocuments, upcomingPayments, activity } = dashboard.data;
  const chartData = monthly.slice(-months);
  const max = Math.max(...chartData.flatMap(m => [m.invoicedCents, m.collectedCents]), 1);
  const seriesLabel = chartData.length ? `${date(chartData[0]!.month, 'monthYearShort')} — ${date(chartData[chartData.length - 1]!.month, 'monthYearShort')}` : t('overview.chart.noActivity');
  const chartLabel = t('overview.chart.label', { months: chartData.map(m => t('overview.chart.monthLabel', { month: date(m.month, 'monthYear'), invoiced: money(m.invoicedCents), collected: money(m.collectedCents) })).join('; ') });
  return <>
    <PageHeader eyebrow={t('overview.eyebrow')} title={t('overview.title')} description={t('overview.welcome', { company: company.name })}><Button className="" onClick={newInvoice} variant="default"><Plus data-icon="inline-start" />{t('documents.new')}</Button></PageHeader>
    <Alert className="overview-banner"><Sparkles /><div><AlertTitle>{t('overview.banner.title')}</AlertTitle><AlertDescription>{t('overview.banner.description')}</AlertDescription></div><Link to="/payments">{t('overview.banner.link')} <ArrowRight size={16} /></Link></Alert>
    <section className="metric-grid" aria-label={t('overview.metrics.label')}>
      <Metric label={t('overview.metrics.revenue')} value={money(metrics.revenueCents)} detail={t('overview.metrics.revenueDetail')} icon={<ArrowUpRight size={19} />} accent />
      <Metric label={t('overview.metrics.outstanding')} value={money(metrics.outstandingCents)} detail={t('overview.metrics.outstandingDetail')} icon={<Wallet size={19} />} />
      <Metric label={t('overview.metrics.overdue')} value={money(metrics.overdueCents)} detail={t('overview.metrics.overdueDetail')} icon={<Clock3 size={19} />} warning={metrics.overdueCents > 0} />
      <Metric label={t('overview.metrics.drafts')} value={String(metrics.draftCount).padStart(2, '0')} detail={`${t('overview.metrics.documentCount', { count: metrics.documentCount })} · ${t('overview.metrics.clientCount', { count: metrics.clientCount })}`} icon={<FileText size={19} />} />
    </section>
    <div className="overview-middle"><Card className="panel revenue-panel"><CardHeader className="panel-heading"><div><CardTitle>{t('overview.chart.title')}</CardTitle><CardDescription>{t('overview.chart.description')}</CardDescription></div><NativeSelect className="subtle-select" aria-label={t('overview.chart.period')} value={months} onChange={e => setMonths(Number(e.target.value))}><NativeSelectOption value={3}>{t('overview.chart.lastMonths', { count: 3 })}</NativeSelectOption><NativeSelectOption value={6}>{t('overview.chart.lastMonths', { count: 6 })}</NativeSelectOption></NativeSelect></CardHeader><div className="chart-summary"><strong>{money(chartData.reduce((sum, m) => sum + m.invoicedCents, 0))}</strong><span>{seriesLabel}</span></div><div className="chart" role="img" aria-label={chartLabel}><div className="chart-grid">{[100, 75, 50, 25, 0].map(p => <div key={p}><span>{compactMoney(max * p / 100 / 100)}</span><i /></div>)}</div><div className="chart-bars">{chartData.map((month, index) => <div className="chart-month" key={month.month}><div className="bar-pair"><div className={cn('bar invoiced', index === chartData.length - 1 && 'latest')} style={{ height: `${Math.max(month.invoicedCents / max * 100, 1)}%` }} title={t('overview.chart.invoicedTitle', { amount: money(month.invoicedCents) })} /><div className="bar collected" style={{ height: `${Math.max(month.collectedCents / max * 100, 1)}%` }} title={t('overview.chart.collectedTitle', { amount: money(month.collectedCents) })} /></div><span>{date(month.month, 'month')}</span></div>)}</div></div><div className="chart-legend"><span><i className="legend-invoiced" />{t('overview.chart.invoiced')}</span><span><i className="legend-collected" />{t('overview.chart.collected')}</span><span className="chart-footnote">{t('overview.chart.footnote')}</span></div></Card>
    <Card className="panel due-panel"><CardHeader className="panel-heading"><div><CardTitle>{t('overview.due.title')}</CardTitle><CardDescription>{t('overview.due.description')}</CardDescription></div><span className="icon-tile"><CalendarDays size={18} /></span></CardHeader><div className="due-list">{upcomingPayments.length ? upcomingPayments.slice(0, 4).map(invoice => <DueItem key={invoice.id} invoice={invoice} />) : <Empty title={t('overview.due.emptyTitle')} description={t('overview.due.emptyDescription')} />}</div><Link className="panel-bottom-link" to="/payments">{t('overview.due.all')} <ArrowRight size={15} /></Link></Card></div>
    <div className="overview-bottom"><Card className="panel recent-panel"><CardHeader className="panel-heading"><div><CardTitle>{t('overview.recent.title')}</CardTitle><CardDescription>{t('overview.recent.description')}</CardDescription></div><Link className="text-button" to="/documents">{t('overview.recent.all')} <ArrowRight size={15} /></Link></CardHeader><DocumentTable documents={recentDocuments.slice(0, 5)} compact /></Card><Card className="panel activity-panel"><CardHeader className="panel-heading"><div><CardTitle>{t('overview.activity.title')}</CardTitle><CardDescription>{t('overview.activity.description')}</CardDescription></div><Activity size={18} /></CardHeader><div className="activity-list">{activity.length ? activity.slice(0, 4).map(item => <ActivityItem key={item.id} item={item} />) : <p className="muted">{t('overview.activity.empty')}</p>}</div><div className="activity-note"><span className="tiny-dot" />{t('overview.activity.note')}</div></Card></div>
  </>;
}
