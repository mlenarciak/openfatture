import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { useI18n } from '@/i18n';
import type { Commercial, Operator } from './commercial-workspace';
import { Attachment } from './download';
import { attachmentUrl } from './received-file';
import type { Quote } from './quote-model';

export function QuotePdf({ workspace, owner, row }: { workspace: Commercial; owner: Operator; row: Quote }) {
  const { t } = useI18n();
  const { api, live, company, operator } = workspace;
  return <Attachment label={t('quote.pdf')} failure="invoices.download.pdfFailed" fetchFile={async signal => {
    await operator(signal, owner);
    const data = await unwrap(api.GET('/v1/quotes/{id}/pdf', {
      params: { path: { id: row.id }, query: { redirect: 'false' } }, parseAs: 'blob', redirect: 'error', signal,
    }));
    const name = (live ? '' : 'TEST-') + 'Preventivo-' + row.id.slice(-8) + '.pdf';
    const mime = data.type.split(';')[0];
    if (mime === 'application/pdf' && await data.slice(0, 5).text() === '%PDF-') return { name, blob: data };
    if (mime !== 'application/json') return;
    const link = JSON.parse(await data.text()) as components['schemas']['QuotePdfLink'];
    if (link.object !== 'artifact_link' || link.artifact !== 'quote' || link.file_name !== name) return;
    const url = attachmentUrl(link, (live ? '/' : '/test/') + 'downloads/pdf/' + company + '/' + link.sha256 + '.pdf', name, Date.now());
    if (url) return { url, name };
  }} />;
}
