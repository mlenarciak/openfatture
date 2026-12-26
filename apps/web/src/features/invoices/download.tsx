import { useEffect, useRef, useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { Button } from '@/components/ui/button';
import { useI18n, type MessageKey } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { assertCurrent, useBilling } from './billing';
import { ifMatch, type InvoiceListItem } from './model';
import { archiveUrl, attachmentUrl, type SdIFile } from './received-file';

type Copy = Pick<InvoiceListItem, 'id' | 'number' | 'status' | 'livemode' | 'version'>;
type Link = components['schemas']['InvoicePdfLink'];
type File = { name: string; url: URL } | { name: string; blob: Blob };

/** A signed link is a short-lived credential. Keep it out of the query cache, markup and errors. */
export function Attachment({ label, description, fetchFile, failure, compact }: {
  label: string; description?: string; fetchFile: (signal: AbortSignal) => Promise<File | undefined>; failure: MessageKey; compact?: boolean;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function download() {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setProblem(undefined);
    try {
      const file = await fetchFile(signal);
      if (signal.aborted) return;
      if (!file) { setProblem(failure); return; }
      if ('blob' in file) { saveBlob(file.blob, file.name); return; }
      const a = document.createElement('a');
      a.rel = 'noreferrer noopener';
      a.referrerPolicy = 'no-referrer';
      a.download = file.name;
      a.href = file.url.href;
      a.click();
    } catch (e) {
      if (!signal.aborted) setProblem(e instanceof V1ProblemError && e.problem.status === 412 ? 'invoices.download.changed'
        : e instanceof V1ProblemError && e.problem.status === 422 ? 'invoices.download.stale' : failure);
    } finally { pending.current = null; if (!signal.aborted) setBusy(false); }
  }
  return <div className="private-download">
    <Button size="sm" variant="outline" type="button" title={compact ? label : undefined} aria-label={description} disabled={busy} onClick={() => void download()}>
      {busy ? <LoaderCircle aria-hidden="true" className="spin" /> : <Download aria-hidden="true" />}{compact ? t('invoices.download.short') : label}
    </Button>
    {problem && <p role="alert">{t(problem)}</p>}
  </div>;
}

export function PrivateDownload({ company, file }: { company: string; file: SdIFile }) {
  const { t } = useI18n();
  const { api, session } = useBilling(company);
  if (!session) return null;
  const label = t(file.kind === 'received' ? 'received.file' : file.kind === 'receipt' ? 'received.notice' :
    file.attempt.state === 'rejected' ? 'proof.rejected' : 'proof.original');
  const name = file.kind === 'received' ? file.row.file_name : file.name;
  return <Attachment label={label} description={label + ' · ' + name} failure="received.failure" fetchFile={async signal => {
    await assertCurrent(session, signal);
    const link = file.kind === 'received'
      ? await unwrap(api.GET('/v1/received_invoices/{id}/xml', { params: { path: { id: file.row.id } }, signal }))
      : await unwrap(api.GET('/v1/invoices/{id}/transmissions/{attempt}/files/{kind}', {
        params: { path: { id: file.attempt.invoice, attempt: file.attempt.number, kind: file.kind } }, signal,
      }));
    const url = archiveUrl(company, file, link, Date.now());
    if (url) return { url, name };
  }} />;
}

export function PdfDownload({ company, invoice, customer }: { company: string; invoice: Copy; customer?: string }) {
  const { t } = useI18n();
  const { api, live, session } = useBilling(company);
  const { id, status, version, number } = invoice;
  const draft = status === 'draft';
  if (status === 'voided' || live !== invoice.livemode || (!draft && !number)) return null;
  const label = t(draft ? 'invoices.download.proforma' : 'invoices.download.pdf');
  const description = customer && [draft ? label + ' ' + t('invoices.download.short') : label, !draft && number, customer].filter(Boolean).join(' · ');
  return <Attachment key={[company, id, live, version].join('/')} compact={!!customer} label={label} description={description}
    failure="invoices.download.pdfFailed" fetchFile={async signal => {
      if (session) await assertCurrent(session, signal);
      const request = api.GET(draft ? '/v1/invoices/{id}/proforma.pdf' : '/v1/invoices/{id}/pdf', {
        params: { path: { id }, query: { redirect: 'false' }, header: ifMatch(version) }, parseAs: 'blob', redirect: 'error', signal,
      });
      const blob = await unwrap(request);
      const mime = blob.type.split(';')[0];
      if (mime === 'application/pdf' && await blob.slice(0, 5).text() === '%PDF-') {
        const name = (await request).response.headers.get('Content-Disposition')?.match(/filename="([\w-][\w.-]*\.pdf)"/i)?.[1];
        return { blob, name: name ?? (live ? '' : 'TEST-') + (draft ? 'Pro-forma-' : '') + id + '.pdf' };
      }
      if (mime !== 'application/json') return;
      const link = JSON.parse(await blob.text()) as Link;
      const name = link.file_name;
      if (link.artifact !== (draft ? 'proforma' : 'pdf') || !/^[\w-][\w.-]{0,150}\.pdf$/.test(name) ||
          (!live && !name.startsWith('TEST-'))) return;
      const url = attachmentUrl(link, (live ? '/' : '/test/') + 'downloads/pdf/' + company + '/' + link.sha256 + '.pdf', name, Date.now());
      if (url) return { url, name };
    }} />;
}
