import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { getConfig } from '@/config';
import { LocalizedError } from '@/i18n';

type Input = components['schemas']['PrepareVatReviewRequest'];
type Descriptor = Input['files'][number];
export type Slot = Descriptor['slot'];
export type Evidence = Partial<Record<Slot, File>>;
export type ReviewState = components['schemas']['VatReview'];
type Ticket = components['schemas']['VatReviewUpload'];
export type TransferStep = Slot | 'preparing' | 'submitting';

const signatures: Record<Descriptor['content_type'], number[]> = {
  'image/jpeg': [255, 216, 255], 'image/png': [137, 80, 78, 71, 13, 10, 26, 10], 'application/pdf': [37, 80, 68, 70, 45],
};
export async function describeFile(slot: Slot, file: File): Promise<Descriptor> {
  if (!file.size || file.size > 5 * 1024 * 1024) throw new LocalizedError('personalReview.invalidSize');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = file.type as Descriptor['content_type'];
  if (!Object.hasOwn(signatures, type) || !signatures[type].every((v, i) => bytes[i] === v)) throw new LocalizedError('personalReview.invalidType');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return { slot, bytes: file.size, content_type: type, sha256: Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') };
}

const formFields = new Set(['key', 'Content-Type', 'Content-Disposition', 'Cache-Control', 'x-amz-algorithm',
  'x-amz-date', 'x-amz-credential', 'x-amz-checksum-algorithm', 'x-amz-checksum-sha256', 'x-amz-server-side-encryption',
  'x-amz-security-token', 'policy', 'x-amz-signature']);

/** A form never sends a bearer token, browser cookies, the user's original filename or a referrer.
 * Pin the exact inbox origin, request, file hash and slot before any document bytes leave the device. */
export function checkForms(origin: string, company: string, ticket: Ticket, descriptors: Descriptor[]) {
  const misdirected = () => new LocalizedError('personalReview.destinationError');
  if (!/^https:\/\/[a-z0-9-]+\.s3\.[a-z]{2}-[a-z]+-\d+\.amazonaws\.com$/.test(origin)
    || ticket.object !== 'vat_review_upload' || ticket.company !== company || !/^vfy_[0-9A-HJKMNP-TV-Z]{26}$/.test(ticket.id)
    || ticket.forms.length !== descriptors.length || !(Date.parse(ticket.expires_at) > Date.now())) throw misdirected();
  return descriptors.map(desc => {
    const form = ticket.forms.find(item => item.slot === desc.slot);
    const digest = btoa(String.fromCharCode(...(desc.sha256.match(/../g) ?? []).map(pair => Number.parseInt(pair, 16))));
    if (!form || form.url !== origin + '/' || form.fields.key !== 'proof/' + ticket.id + '/' + desc.slot
      || form.fields['Content-Type'] !== desc.content_type || form.fields['x-amz-checksum-sha256'] !== digest
      || form.fields['x-amz-checksum-algorithm'] !== 'SHA256' || form.fields['x-amz-server-side-encryption'] !== 'AES256'
      || form.fields['Content-Disposition'] !== 'attachment' || form.fields['Cache-Control'] !== 'private, no-store'
      || !form.fields.policy || !/^[a-f0-9]{64}$/.test(form.fields['x-amz-signature'] ?? '')
      || Object.keys(form.fields).some(key => !formFields.has(key))) throw misdirected();
    return form;
  });
}

export async function changeReview(company: string, id: string, action: 'withdraw' | 'submit', signal: AbortSignal) {
  const result = await unwrap(boundV1(company, 'live').POST('/v1/company/vat_review', { body: { id, action }, signal }));
  if (result.company !== company || result.id !== id || result.status !== (action === 'submit' ? 'pending' : 'withdrawn')) throw new LocalizedError('personalReview.mismatch');
}

export async function transferEvidence(input: { company: string; version: number; vat?: string; evidence: Evidence },
  signal: AbortSignal, progress: (step: TransferStep) => void) {
  const origin = getConfig().reviewUploadOrigin;
  if (!origin) throw new LocalizedError('personalReview.destinationError');
  progress('preparing');
  const manual = input.vat !== undefined;
  const slots: Slot[] = manual ? ['front', 'back'] : ['front', 'back', 'certificate'];
  const files: Descriptor[] = [];
  for (const slot of slots) {
    const file = input.evidence[slot];
    if (!file) throw new LocalizedError('personalReview.missingFiles');
    const desc = await describeFile(slot, file);
    if (files.some(f => f.sha256 === desc.sha256)) throw new LocalizedError('personalReview.duplicate');
    files.push(desc);
  }
  signal.throwIfAborted();
  const ticket = await unwrap(boundV1(input.company, 'live').POST('/v1/company/vat_review/uploads', {
    body: { profile_version: input.version, acknowledge: true, files, ...(manual ? { proof: 'manual', vat_number: input.vat } : { proof: 'certificate' }) }, signal,
  }));
  const forms = checkForms(origin, input.company, ticket, files);
  for (const form of forms) {
    signal.throwIfAborted();
    progress(form.slot);
    const data = new FormData();
    for (const [k, v] of Object.entries(form.fields)) data.append(k, v);
    data.append('file', input.evidence[form.slot]!, 'document');
    const response = await fetch(form.url, { method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', body: data, signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) });
    if (!response.ok) throw new LocalizedError('personalReview.interrupted');
  }
  signal.throwIfAborted();
  progress('submitting');
  await changeReview(input.company, ticket.id, 'submit', signal);
}
