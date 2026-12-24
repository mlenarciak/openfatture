import type { components } from '@/api/v1-schema';
import { downloadable, type Transmission } from './model';

export type Received = components['schemas']['ReceivedInvoice'];
export type SdIFile = { kind: 'received'; row: Received } | { kind: 'receipt' | 'invoice'; attempt: Transmission; name: string };
type Link = components['schemas']['SdiArtifactLink'];
const digest = /^[a-f0-9]{64}$/;

export function receivedFile(row: Received) {
  return row.object === 'received_invoice' && row.livemode === true && /^rin_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.id) &&
    digest.test(row.sha256) && !!row.file_name && !!row.sdi_id && Number.isFinite(Date.parse(row.received_at));
}

/** The API exposes evidence only for a reconciled direct attempt. Never export an invoice to get its notice. */
export function receiptFile(attempt: Transmission): SdIFile | undefined {
  const type = attempt.state === 'delivered' ? 'RC' : attempt.state === 'not_delivered' ? 'MC' : attempt.state === 'rejected' ? 'NS' : undefined;
  const notice = attempt.notifications[0];
  if (!type || !attempt.livemode || attempt.adapter !== 'sdi-direct' || !attempt.prepared ||
      !attempt.file_name || !notice?.file_name || notice.type !== type || attempt.hash_mismatch || attempt.operator_alarm ||
      !Number.isSafeInteger(attempt.number) || attempt.number < 1) return;
  if (attempt.evidence) {
    const pair = attempt.evidence.files;
    if (!pair || !attempt.sdi_id || attempt.notifications.length !== 1 || !digest.test(pair.receipt.sha256) ||
        pair.receipt.artifact !== 'receipt' || pair.receipt.file_name !== notice.file_name || pair.receipt.bytes <= 0 ||
        pair.invoice.artifact !== (type === 'NS' ? 'rejected' : 'fiscal_original') || !digest.test(pair.invoice.sha256) ||
        pair.invoice.file_name !== attempt.file_name || pair.invoice.sha256 !== attempt.prepared.sha256 ||
        pair.invoice.bytes <= 0 || pair.invoice.bytes !== attempt.prepared.bytes ||
        !attempt.file_name.endsWith('.xml') || !notice.file_name.startsWith(attempt.file_name.slice(0, -4) + '_' + type + '_')) return;
  }
  return { kind: 'receipt', attempt, name: notice.file_name };
}

export function transmittedFile(attempt: Transmission): SdIFile | undefined {
  const descriptor = attempt.evidence?.files?.invoice;
  if (!descriptor || !receiptFile(attempt)) return;
  return { kind: 'invoice', attempt, name: descriptor.file_name };
}

/** A temporary archive link must agree with the selected company, file and expected attachment response. */
export function archiveUrl(company: string, file: SdIFile, link: Link, now: number): URL | undefined {
  if (file.kind === 'received') {
    if (link.artifact !== 'received' || link.sha256 !== file.row.sha256 || !receivedFile(file.row)) return;
  } else {
    const descriptor = file.attempt.evidence?.files?.[file.kind];
    if (!receiptFile(file.attempt) || (file.kind === 'invoice' && !descriptor) ||
        link.artifact !== (descriptor?.artifact ?? 'receipt') ||
        (descriptor && (link.sha256 !== descriptor.sha256 || file.name !== descriptor.file_name))) return;
  }
  const name = file.kind === 'received' ? file.row.file_name : file.name;
  const folder = link.artifact === 'receipt' ? 'receipts' : link.artifact === 'fiscal_original' ? 'issued' : link.artifact;
  return attachmentUrl(link, '/sdi/' + folder + '/' + company + '/' + link.sha256 + '.xml', name, now);
}

export function attachmentUrl(link: Link | components['schemas']['InvoicePdfLink' | 'QuotePdfLink' | 'DeliveryNotePdfLink'], path: string, name: string, now: number): URL | undefined {
  if (link.object !== 'artifact_link' || !digest.test(link.sha256) || !(Date.parse(link.expires_at) > now) ||
      Date.parse(link.expires_at) > now + 360_000 || !name || name !== link.file_name || !/^https:\/\//.test(link.url)) return;
  const url = downloadable(link.url);
  if (!url || url.hash || url.pathname !== path) return;
  const q = url.searchParams;
  if (new Set(q.keys()).size !== q.size || !/^[a-f0-9]{64}$/.test(q.get('X-Amz-Signature') ?? '') ||
      q.get('X-Amz-Expires') !== '300' || q.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' ||
      q.get('response-cache-control') !== 'private, no-store' || q.get('response-content-type') !== 'application/octet-stream' ||
      q.get('response-content-disposition') !== 'attachment; filename="' + name.replace(/[^A-Za-z0-9._-]/g, '_') + '"') return;
  return url;
}
