import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { useI18n } from '@/i18n';
import type { Selected } from './delivery-actions';
import { pdfName } from './delivery-model';
import { Attachment } from './download';
import { attachmentUrl } from './received-file';

export function DeliveryPdf({ workspace, owner, row }: Selected) {
  const { t } = useI18n();
  const { api, live, company, operator } = workspace;
  return <Attachment label={t('ddt.pdf')} failure="invoices.download.pdfFailed" fetchFile={async signal => {
    await operator(signal, owner);
    const data = await unwrap(api.GET('/v1/delivery_notes/{id}/pdf', {
      params: { path: { id: row.id }, query: { redirect: 'false', version: String(row.version) } }, parseAs: 'blob', redirect: 'error', signal,
    }));
    const name = pdfName(row);
    const mime = data.type.split(';')[0];
    if (mime === 'application/pdf' && await data.slice(0, 5).text() === '%PDF-') return { name, blob: data };
    if (mime !== 'application/json') return;
    const link = JSON.parse(await data.text()) as components['schemas']['DeliveryNotePdfLink'];
    if (link.object !== 'artifact_link' || link.artifact !== 'delivery_note' || link.file_name !== name) return;
    const url = attachmentUrl(link, (live ? '/' : '/test/') + 'downloads/pdf/' + company + '/' + link.sha256 + '.pdf', name, Date.now());
    if (url) return { url, name };
  }} />;
}
