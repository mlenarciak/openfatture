import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Building2, Check, CircleHelp, LoaderCircle, Plus, ShieldCheck, Zap } from 'lucide-react';
import { addDays, todayInRome, type BulkJob, type BulkJobInput, type Integration } from '@openfatture/domain';
import { getConfig, isPublicDemo } from '@/auth';
import { request } from '@/api';
import { useI18n, type I18n, type MessageKey } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, ErrorNotice, FormError, FormField, Loading, Modal, PageHeader } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { FieldGroup } from '@/components/ui/field';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';
import { SdiReadiness } from './sdi-readiness';

const bulkTypes = ['invoice_download', 'receipt_download', 'stamp_duty_lists'] as const;
const bulkLabel = (type: string): MessageKey | undefined => (bulkTypes as readonly string[]).includes(type) ? `bulkType.${type as (typeof bulkTypes)[number]}` : undefined;
const officialDocs: Record<string, string> = {
  'sdi-channel': 'https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/',
  sdicoop: 'https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop',
};
const conservationDocs = 'https://www.agenziaentrate.gov.it/portale/web/guest/schede/comunicazioni/fatture-e-corrispettivi/conservazione-fatture-elettroniche';

/**
 * The legacy `/api` describes its three fixed channels in Italian; they are written here from the catalogue, by id.
 * An unknown id keeps the server's text, marked `lang="it"` (WCAG 3.1.2). The browser demo writes its own
 * descriptions in the page's language, so they are shown as received.
 */
const integrationCopy: Record<Integration['id'], { name: MessageKey; description: MessageKey; capabilities: MessageKey[] }> = {
  'sdi-channel': { name: 'connections.integrations.sdiChannel.name', description: 'connections.integrations.sdiChannel.description', capabilities: ['connections.integrations.sdiChannel.testInvoices', 'connections.integrations.sdiChannel.testNotifications'] },
  sdicoop: { name: 'connections.integrations.sdicoop.name', description: 'connections.integrations.sdicoop.description', capabilities: ['connections.integrations.sdicoop.invoices', 'connections.integrations.sdicoop.receipts', 'connections.integrations.sdicoop.stampDuty'] },
  conservation: { name: 'connections.integrations.conservation.name', description: 'connections.integrations.conservation.description', capabilities: [] },
};
export function integrationText(integration: Integration, t: I18n['t'], demo = isPublicDemo()): { name: string; description: string; capabilities: string[]; lang?: 'it' } {
  const copy = demo ? undefined : integrationCopy[integration.id];
  if (copy) return { name: t(copy.name), description: t(copy.description), capabilities: copy.capabilities.map(key => t(key)) };
  return { name: integration.name, description: integration.description, capabilities: integration.capabilities, ...(demo ? {} : { lang: 'it' as const }) };
}
/**
 * The details of a bulk request. The legacy `/api` has one state, `awaiting_configuration`, with one fixed Italian
 * message, written here from the catalogue; the browser demo writes its own message in the page's language.
 */
export function jobMessage(job: BulkJob, t: I18n['t'], demo = isPublicDemo()): { text: string; lang?: 'it' } {
  return demo ? { text: job.message } : { text: t('connections.jobs.awaitingConfiguration') };
}

function IntegrationCard({ integration, demo }: { integration: Integration; demo: boolean }) {
  const { t } = useI18n();
  const { name, description, capabilities, lang } = integrationText(integration, t);
  return <Card className="panel integration-card"><div className="integration-card-top"><span className={cn('integration-symbol', integration.id)}>{integration.id === 'sdicoop' || integration.id === 'sdi-channel' ? <Building2 size={26} /> : integration.id === 'conservation' ? <ShieldCheck size={26} /> : <Zap size={26} />}</span><Badge variant={integration.status === 'configured' ? 'secondary' : 'outline'}>{t(integrationStatus(integration, demo))}</Badge></div><h2 lang={lang}>{name}</h2><p lang={lang}>{description}</p><div className="capabilities" lang={lang}>{capabilities.map(capability => <span key={capability}><Check size={13} />{capability}</span>)}</div><a className="text-button" target="_blank" rel="noreferrer" href={officialDocs[integration.id] ?? conservationDocs}>{t('common.officialDocs')} <ArrowUpRight size={15} /></a></Card>;
}

function integrationStatus(integration: Integration, demo: boolean): MessageKey {
  if (integration.id === 'sdi-channel') return demo ? 'integrationStatus.simulation' : integration.status === 'configured' ? 'integrationStatus.testPreparation' : 'integrationStatus.toConfigure';
  return integration.status === 'configured' ? 'integrationStatus.configured' : integration.status === 'unavailable' ? 'integrationStatus.unavailable' : 'integrationStatus.toConfigure';
}

export function Connections() {
  const integrations = useQuery({ queryKey: ['integrations'], queryFn: () => request<Integration[]>('/api/integrations') });
  const jobs = useQuery({ queryKey: ['bulk-jobs'], queryFn: () => request<BulkJob[]>('/api/bulk-jobs') });
  const { t, locale, date } = useI18n();
  const [creating, setCreating] = useState(false);
  const demo = isPublicDemo() || getConfig().auth.mode === 'demo';
  const operatorReadiness = !isPublicDemo() && getConfig().auth.mode === 'cognito' ? integrations.data?.find(integration => integration.id === 'sdi-channel')?.operatorReadiness : undefined;
  return <><PageHeader eyebrow={t('connections.eyebrow')} title={t('connections.title')} description={t('connections.description')}><Button className="" onClick={() => setCreating(true)} variant="default"><Plus data-icon="inline-start" />{t('connections.newBulk')}</Button></PageHeader><div className="integration-grid">{integrations.isPending ? <Loading /> : integrations.error ? <ErrorNotice error={integrations.error} /> : integrations.data.map(integration => <IntegrationCard key={integration.id} integration={integration} demo={demo} />)}</div>{operatorReadiness && <SdiReadiness readiness={operatorReadiness} />}{isPublicDemo() && <Alert className="sdi-demo-note"><ShieldCheck /><AlertTitle>{t('connections.demoNote.title')}</AlertTitle><AlertDescription>{t('connections.demoNote.description')}</AlertDescription></Alert>}<div className="sdi-explainer"><span className="icon-tile"><CircleHelp size={23} /></span><div><h2>{t('connections.explainer.title')}</h2><p>{t('connections.explainer.smts')}</p><p>{t('connections.explainer.internal')}</p><Badge className="version-tag" variant="outline">{t('connections.explainer.specVersion')}</Badge><a className="text-button guide-link" target="_blank" rel="noreferrer" href={`/docs/${locale}/guides/guida-rapida-aziende/`}>{t('connections.explainer.companyGuide')} <ArrowUpRight size={14} /></a><a className="text-button guide-link" target="_blank" rel="noreferrer" href="/docs/en/guides/sdi-integration-testing/" hrefLang="en">{t('connections.explainer.sdiChecklist')} <ArrowUpRight size={14} /></a></div></div><Card className="panel"><CardHeader className="panel-heading"><div><CardTitle>{t('connections.jobs.title')}</CardTitle><CardDescription>{t('connections.jobs.description')}</CardDescription></div><Badge className="count" variant="outline">{jobs.data?.length ?? 0}</Badge></CardHeader>{jobs.isPending ? <Loading /> : jobs.error ? <ErrorNotice error={jobs.error} /> : jobs.data.length ? <div className="table-scroll"><Table><TableHeader><TableRow><TableHead>{t('connections.jobs.type')}</TableHead><TableHead>{t('connections.jobs.period')}</TableHead><TableHead>{t('connections.jobs.status')}</TableHead><TableHead>{t('connections.jobs.details')}</TableHead></TableRow></TableHeader><TableBody>{jobs.data.map(job => { const label = bulkLabel(job.type); const message = jobMessage(job, t); return <TableRow key={job.id}><TableCell><strong>{label ? t(label) : job.type}</strong></TableCell><TableCell>{date(job.dateFrom)} — {date(job.dateTo)}</TableCell><TableCell><Badge variant="outline">{t('integrationStatus.toConfigure')}</Badge></TableCell><TableCell className="job-message" lang={message.lang}>{message.text}</TableCell></TableRow>; })}</TableBody></Table></div> : <Empty title={t('connections.jobs.emptyTitle')} description={t('connections.jobs.emptyDescription')} />}</Card>{creating && <BulkModal onClose={() => setCreating(false)} />}</>;
}

function BulkModal({ onClose }: { onClose: () => void }) {
  const { notify } = useWorkspace();
  const { t } = useI18n();
  const cache = useQueryClient();
  const create = useMutation({
    mutationFn: (body: BulkJobInput) => request<BulkJob>('/api/bulk-jobs', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['bulk-jobs'] });
      await cache.invalidateQueries({ queryKey: ['dashboard'] });
      notify(t('connections.bulkForm.saved'));
      onClose();
    },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    create.mutate({ type: String(form.get('type')) as BulkJobInput['type'], dateFrom: String(form.get('dateFrom')), dateTo: String(form.get('dateTo')) });
  }
  const today = todayInRome();
  return <Modal title={t('connections.bulkForm.title')} subtitle={t('connections.bulkForm.subtitle')} onClose={onClose}><form onSubmit={submit}><div className="modal-body"><FieldGroup className="form-grid"><FormField label={t('connections.bulkForm.type')} className="full-width"><NativeSelect name="type">{bulkTypes.map(type => <NativeSelectOption key={type} value={type}>{t(`bulkType.${type}`)}</NativeSelectOption>)}</NativeSelect></FormField><FormField label={t('connections.bulkForm.from')}><Input name="dateFrom" type="date" defaultValue={addDays(today, -30)} required /></FormField><FormField label={t('connections.bulkForm.to')}><Input name="dateTo" type="date" defaultValue={today} required /></FormField></FieldGroup><div className="inline-info compact"><ShieldCheck size={19} /><p>{t('connections.bulkForm.notice')}</p></div><FormError error={create.error} /></div><div className="modal-footer"><Button type="button" className="" onClick={onClose} variant="outline">{t('common.cancel')}</Button><Button className="" disabled={create.isPending} variant="default">{create.isPending ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}{t('connections.bulkForm.submit')}</Button></div></form></Modal>;
}
