import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Check, FileCheck2, LoaderCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { addDays, calculateTotals, todayInRome, type Client, type Document as Invoice, type DocumentInput, type InvoiceLine } from '@openfatture/domain';
import { downloadXml, request } from '@/api';
import { useI18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { FormError, FormField, Modal, Status } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { FieldGroup } from '@/components/ui/field';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

const emptyLine = (): InvoiceLine => ({ description: '', quantity: 1, unitPriceCents: 0, vatRate: 22 });

export function InvoiceModal({ onClose }: { onClose: () => void }) {
  const { notify } = useWorkspace();
  const { t, money } = useI18n();
  const cache = useQueryClient();
  const clients = useQuery({ queryKey: ['clients'], queryFn: () => request<Client[]>('/api/clients') });
  const [lines, setLines] = useState<InvoiceLine[]>([emptyLine()]);
  const [inputError, setInputError] = useState<Error | null>(null);
  const create = useMutation({
    mutationFn: (body: DocumentInput) => request<Invoice>('/api/documents', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: async () => { await cache.invalidateQueries(); notify(t('documents.invoiceForm.saved')); onClose(); },
  });
  const totals = (() => { try { return calculateTotals(lines); } catch { return { netCents: 0, vatCents: 0, totalCents: 0 }; } })();
  const update = (index: number, patch: Partial<InvoiceLine>) => setLines(current => current.map((line, i) => i === index ? { ...line, ...patch } : line));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setInputError(null);
    const form = new FormData(e.currentTarget);
    if (String(form.get('dueDate')) < String(form.get('date'))) return setInputError(new Error(t('documents.invoiceForm.dueBeforeDate')));
    create.mutate({ clientId: String(form.get('clientId')), kind: String(form.get('kind')) as DocumentInput['kind'], date: String(form.get('date')), dueDate: String(form.get('dueDate')), notes: String(form.get('notes')), lines });
  }
  const today = todayInRome();
  return <Modal title={t('documents.invoiceForm.title')} subtitle={t('documents.invoiceForm.subtitle')} onClose={onClose} wide><form onSubmit={submit}><div className="modal-body"><FieldGroup className="form-grid"><FormField label={t('documents.invoiceForm.kind')}><NativeSelect name="kind" defaultValue="invoice"><NativeSelectOption value="invoice">{t('documentKind.invoice')}</NativeSelectOption><NativeSelectOption value="quote">{t('documentKind.quote')}</NativeSelectOption><NativeSelectOption value="credit_note">{t('documentKind.credit_note')}</NativeSelectOption></NativeSelect></FormField><FormField label={t('documents.invoiceForm.client')}><NativeSelect name="clientId" required defaultValue=""><NativeSelectOption value="" disabled>{t('documents.invoiceForm.selectClient')}</NativeSelectOption>{clients.data?.map(client => <NativeSelectOption key={client.id} value={client.id}>{client.name}</NativeSelectOption>)}</NativeSelect></FormField><FormField label={t('documents.invoiceForm.date')}><Input type="date" name="date" defaultValue={today} required /></FormField><FormField label={t('documents.invoiceForm.dueDate')}><Input type="date" name="dueDate" defaultValue={addDays(today, 30)} required /></FormField></FieldGroup>{clients.error && <FormError error={clients.error} />}{clients.data?.length === 0 && <p className="form-error">{t('documents.invoiceForm.noClients')}</p>}<div className="form-section-heading"><h3>{t('documents.invoiceForm.linesTitle')}</h3><span>{t('documents.invoiceForm.linesHint')}</span></div><div className="line-editor">{lines.map((line, i) => <div className="invoice-line" key={i}><FormField label={t('documents.line.description')} className="line-description"><Input aria-label={t('documents.line.descriptionRow', { row: i + 1 })} value={line.description} onChange={e => update(i, { description: e.target.value })} placeholder={t('documents.line.descriptionPlaceholder')} required maxLength={300} /></FormField><FormField label={t('documents.line.quantity')}><Input aria-label={t('documents.line.quantityRow', { row: i + 1 })} type="number" min="0.001" max="10000" step="0.001" required value={line.quantity} onChange={e => update(i, { quantity: Number(e.target.value) })} /></FormField><FormField label={t('documents.line.price')}><Input aria-label={t('documents.line.priceRow', { row: i + 1 })} type="number" min="0" step="0.01" required value={line.unitPriceCents / 100} onChange={e => update(i, { unitPriceCents: Math.round(Number(e.target.value) * 100) })} /></FormField><FormField label={t('documents.line.vat')}><NativeSelect aria-label={t('documents.line.vatRow', { row: i + 1 })} value={line.vatRate} onChange={e => update(i, { vatRate: Number(e.target.value) as InvoiceLine['vatRate'] })}>{[4, 5, 10, 22].map(rate => <NativeSelectOption key={rate} value={rate}>{rate}%</NativeSelectOption>)}</NativeSelect></FormField><Button className="icon-button remove-line" type="button" aria-label={t('documents.line.removeRow', { row: i + 1 })} disabled={lines.length === 1} onClick={() => setLines(current => current.filter((_, index) => index !== i))} variant="ghost" size="icon"><Trash2 data-icon="inline-start" /></Button></div>)}</div><Button className="text-button add-line" type="button" disabled={lines.length >= 100} onClick={() => setLines(current => [...current, emptyLine()])} variant="ghost"><Plus data-icon="inline-start" />{t('documents.line.add')}</Button><div className="invoice-bottom"><FormField label={t('documents.invoiceForm.notes')}><Textarea name="notes" placeholder={t('documents.invoiceForm.notesPlaceholder')} maxLength={2000} rows={3} /></FormField><dl className="totals"><div><dt>{t('documents.totals.net')}</dt><dd>{money(totals.netCents)}</dd></div><div><dt>{t('documents.totals.vat')}</dt><dd>{money(totals.vatCents)}</dd></div><div className="total-final"><dt>{t('documents.totals.documentTotal')}</dt><dd>{money(totals.totalCents)}</dd></div></dl></div><FormError error={inputError ?? create.error} /></div><div className="modal-footer"><Button className="" type="button" onClick={onClose} variant="outline">{t('common.cancel')}</Button><Button className="" type="submit" disabled={create.isPending || clients.isPending || !clients.data?.length} variant="default">{create.isPending ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{t('documents.invoiceForm.save')}</Button></div></form></Modal>;
}

export function DocumentModal({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const { notify } = useWorkspace();
  const { t, date, money } = useI18n();
  const cache = useQueryClient();
  const detail = useQuery({ queryKey: ['documents', invoice.id], queryFn: () => request<Invoice>(`/api/documents/${invoice.id}`), initialData: invoice, staleTime: 0 });
  const doc = detail.data;
  const [downloadError, setDownloadError] = useState<Error | null>(null);
  const [downloading, setDownloading] = useState(false);
  const issue = useMutation({
    mutationFn: () => request<Invoice>(`/api/documents/${doc.id}/issue`, { method: 'POST' }),
    onSuccess: async updated => { cache.setQueryData(['documents', invoice.id], updated); await cache.invalidateQueries(); notify(t('documents.detail.readyDone')); },
  });
  async function download() {
    setDownloading(true);
    setDownloadError(null);
    try { await downloadXml(doc.id); notify(t('documents.detail.xmlDownloaded')); }
    catch (error) { setDownloadError(error as Error); }
    finally { setDownloading(false); }
  }
  return <Modal title={`${t(`documentKind.${doc.kind}`)} ${doc.number}`} subtitle={doc.clientName} onClose={onClose} wide><div className="modal-body"><div className="document-detail-top"><Status status={doc.status} /><span>{t('documents.detail.createdOn', { date: date(doc.createdAt) })}</span></div><div className="detail-summary"><div><span>{t('documents.detail.client')}</span><strong>{doc.clientName}</strong></div><div><span>{t('documents.detail.date')}</span><strong>{date(doc.date)}</strong></div><div><span>{t('documents.detail.dueDate')}</span><strong>{date(doc.dueDate)}</strong></div><div><span>{t('documents.detail.balance')}</span><strong>{money(doc.totalCents - doc.paidCents)}</strong></div></div><div className="table-scroll"><Table className="detail-table"><TableHeader><TableRow><TableHead>{t('documents.line.description')}</TableHead><TableHead>{t('documents.line.quantity')}</TableHead><TableHead>{t('documents.line.unitPrice')}</TableHead><TableHead>{t('documents.line.vat')}</TableHead></TableRow></TableHeader><TableBody>{doc.lines.map((line, index) => <TableRow key={index}><TableCell>{line.description}</TableCell><TableCell>{line.quantity}</TableCell><TableCell>{money(line.unitPriceCents)}</TableCell><TableCell>{line.vatRate}%</TableCell></TableRow>)}</TableBody></Table></div><div className="invoice-bottom"><p className="document-notes">{doc.notes || t('documents.detail.noNotes')}</p><dl className="totals"><div><dt>{t('documents.totals.net')}</dt><dd>{money(doc.netCents)}</dd></div><div><dt>{t('documents.totals.vat')}</dt><dd>{money(doc.vatCents)}</dd></div><div className="total-final"><dt>{t('documents.totals.total')}</dt><dd>{money(doc.totalCents)}</dd></div></dl></div><div className="inline-info compact"><ShieldCheck size={19} /><p>{t('documents.detail.xmlNotice')}</p></div><FormError error={issue.error ?? downloadError} /></div><div className="modal-footer"><Button className="" onClick={download} disabled={downloading || doc.kind === 'quote'} variant="outline">{downloading ? <LoaderCircle size={16} className="spin" /> : <ArrowDownToLine size={16} />}{t('documents.detail.downloadXml')}</Button>{doc.status === 'draft' && <Button className="" onClick={() => issue.mutate()} disabled={issue.isPending} variant="default">{issue.isPending ? <LoaderCircle size={16} className="spin" /> : <FileCheck2 size={16} />}{t('documents.detail.markReady')}</Button>}</div></Modal>;
}
