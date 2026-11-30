import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, Check, CheckCheck, Clock3, LoaderCircle, Plus, Wallet } from 'lucide-react';
import { todayInRome, type Document as Invoice, type Payment, type PaymentInput } from '@openfatture/domain';
import { request } from '@/api';
import { useI18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, ErrorNotice, FormError, FormField, Loading, Metric, Modal, PageHeader } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { FieldGroup } from '@/components/ui/field';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

export function Payments() {
  const documents = useQuery({ queryKey: ['documents'], queryFn: () => request<Invoice[]>('/api/documents') });
  const payments = useQuery({ queryKey: ['payments'], queryFn: () => request<Payment[]>('/api/payments') });
  const { t, date, money } = useI18n();
  const [recording, setRecording] = useState<Invoice | null>(null);
  const [filter, setFilter] = useState('all');
  const today = todayInRome();
  const open = (documents.data ?? []).filter(doc => doc.kind === 'invoice' && !['draft', 'rejected', 'paid'].includes(doc.status) && doc.totalCents > doc.paidCents).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const filtered = open.filter(doc => filter !== 'overdue' || doc.dueDate < today);
  const paidTotal = (payments.data ?? []).reduce((sum, p) => sum + p.amountCents, 0);
  return <><PageHeader eyebrow={t('payments.eyebrow')} title={t('payments.title')} description={t('payments.description')} /><div className="payment-metrics"><Metric label={t('payments.metrics.recorded')} value={money(paidTotal)} detail={t('payments.metrics.recordedDetail', { count: payments.data?.length ?? 0 })} icon={<CheckCheck size={19} />} accent /><Metric label={t('payments.metrics.outstanding')} value={money(open.reduce((sum, doc) => sum + doc.totalCents - doc.paidCents, 0))} detail={t('payments.metrics.outstandingDetail', { count: open.length })} icon={<Wallet size={19} />} /><Metric label={t('payments.metrics.overdue')} value={money(open.filter(doc => doc.dueDate < today).reduce((sum, doc) => sum + doc.totalCents - doc.paidCents, 0))} detail={t('payments.metrics.overdueDetail')} icon={<Clock3 size={19} />} warning /></div><Card className="panel"><div className="list-toolbar"><h2>{t('payments.schedule.title')}</h2><ToggleGroup type="single" className="tabs" aria-label={t('payments.schedule.filterLabel')} value={filter} onValueChange={value => { if (value) setFilter(value); }}><ToggleGroupItem value="all">{t('payments.schedule.all')}</ToggleGroupItem><ToggleGroupItem value="overdue">{t('payments.schedule.overdue')}</ToggleGroupItem></ToggleGroup></div>{documents.isPending ? <Loading /> : documents.error ? <ErrorNotice error={documents.error} /> : !filtered.length ? <Empty title={t('payments.schedule.emptyTitle')} description={t('payments.schedule.emptyDescription')} /> : <div className="table-scroll"><Table><TableHeader><TableRow><TableHead>{t('payments.schedule.clientDocument')}</TableHead><TableHead>{t('payments.schedule.dueDate')}</TableHead><TableHead>{t('payments.schedule.balance')}</TableHead><TableHead /></TableRow></TableHeader><TableBody>{filtered.map(doc => <TableRow key={doc.id}><TableCell><strong>{doc.clientName}</strong><small className="table-subline">{doc.number}</small></TableCell><TableCell><span className={doc.dueDate < today ? 'overdue-label' : ''}>{date(doc.dueDate)} {doc.dueDate < today && t('common.overdueSuffix')}</span></TableCell><TableCell className="money">{money(doc.totalCents - doc.paidCents)}</TableCell><TableCell><Button className="" onClick={() => setRecording(doc)} variant="outline" size="sm"><Plus data-icon="inline-start" />{t('payments.record')}</Button></TableCell></TableRow>)}</TableBody></Table></div>}</Card><Card className="panel payment-history"><CardHeader className="panel-heading"><div><CardTitle>{t('payments.history.title')}</CardTitle><CardDescription>{t('payments.history.description')}</CardDescription></div><ArrowDownLeft size={19} /></CardHeader>{payments.isPending ? <Loading /> : payments.error ? <ErrorNotice error={payments.error} /> : payments.data.length ? <div className="table-scroll"><Table><TableHeader><TableRow><TableHead>{t('payments.history.client')}</TableHead><TableHead>{t('payments.history.document')}</TableHead><TableHead>{t('payments.history.date')}</TableHead><TableHead>{t('payments.history.method')}</TableHead><TableHead>{t('payments.history.amount')}</TableHead></TableRow></TableHeader><TableBody>{payments.data.map(p => <TableRow key={p.id}><TableCell><strong>{p.clientName}</strong></TableCell><TableCell>{p.documentNumber}</TableCell><TableCell>{date(p.date)}</TableCell><TableCell>{t(`paymentMethod.${p.method}`)}</TableCell><TableCell className="money positive">+ {money(p.amountCents)}</TableCell></TableRow>)}</TableBody></Table></div> : <Empty title={t('payments.history.emptyTitle')} description={t('payments.history.emptyDescription')} />}</Card>{recording && <PaymentModal invoice={recording} onClose={() => setRecording(null)} />}</>;
}

function PaymentModal({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const { notify } = useWorkspace();
  const { t, money } = useI18n();
  const cache = useQueryClient();
  const remaining = invoice.totalCents - invoice.paidCents;
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const create = useMutation({
    mutationFn: (body: PaymentInput) => request<Payment>('/api/payments', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) }),
    onSuccess: async () => { await cache.invalidateQueries(); notify(t('payments.form.recorded')); onClose(); },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    create.mutate({ documentId: invoice.id, amountCents: Math.round(Number(form.get('amount')) * 100), date: String(form.get('date')), method: String(form.get('method')) as PaymentInput['method'], reference: String(form.get('reference')) });
  }
  return <Modal title={t('payments.form.title')} subtitle={`${invoice.number} · ${invoice.clientName}`} onClose={onClose}><form onSubmit={submit}><div className="modal-body"><div className="payment-callout"><span>{t('payments.schedule.balance')}</span><strong>{money(remaining)}</strong></div><FieldGroup className="form-grid"><FormField label={t('payments.form.amount')}><Input name="amount" type="number" min="0.01" max={remaining / 100} step="0.01" defaultValue={remaining / 100} required /></FormField><FormField label={t('payments.form.date')}><Input name="date" type="date" defaultValue={todayInRome()} required /></FormField><FormField label={t('payments.form.method')}><NativeSelect name="method"><NativeSelectOption value="bank_transfer">{t('paymentMethod.bank_transfer_long')}</NativeSelectOption><NativeSelectOption value="card">{t('paymentMethod.card')}</NativeSelectOption><NativeSelectOption value="cash">{t('paymentMethod.cash')}</NativeSelectOption></NativeSelect></FormField><FormField label={t('payments.form.reference')}><Input name="reference" placeholder={t('payments.form.referencePlaceholder')} maxLength={160} /></FormField></FieldGroup><FormError error={create.error} /></div><div className="modal-footer"><Button type="button" className="" onClick={onClose} variant="outline">{t('common.cancel')}</Button><Button className="" disabled={create.isPending} variant="default">{create.isPending ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{t('payments.record')}</Button></div></form></Modal>;
}
