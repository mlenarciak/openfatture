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
async function snapshot(slot: Slot, file: File): Promise<{ descriptor: Descriptor; blob: Blob }> {
  if (!file.size || file.size > 5 * 1024 * 1024) throw new LocalizedError('personalReview.invalidSize');
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const type = file.type as Descriptor['content_type'];
    if (bytes.length !== file.size || !Object.hasOwn(signatures, type) || !signatures[type].every((v, i) => bytes[i] === v)) {
      throw new LocalizedError('personalReview.invalidType');
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    // Keep an immutable copy of exactly the bytes that were checked. Never re-open the file by name.
    return { descriptor: { slot, bytes: bytes.length, content_type: type, sha256 }, blob: new Blob([bytes], { type }) };
  } finally { bytes.fill(0); }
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

export async function transferEvidence(input: { company: string; version: number; vat?: string; evidence: Evidence; selfieConsent?: true },
  signal: AbortSignal, progress: (step: TransferStep) => void) {
  const origin = getConfig().reviewUploadOrigin;
  if (!origin) throw new LocalizedError('personalReview.destinationError');
  progress('preparing');
  const manual = input.vat !== undefined;
  const hosted = input.selfieConsent === true;
  if (hosted && (manual || input.evidence.front || input.evidence.back || input.evidence.certificate?.type !== 'application/pdf')) {
    throw new LocalizedError('personalReview.selfie.pdf');
  }
  const slots: Slot[] = hosted ? ['certificate'] : manual ? ['front', 'back'] : ['front', 'back', 'certificate'];
  const files: Descriptor[] = [];
  const snapshots = new Map<Slot, Blob>();
  for (const slot of slots) {
    signal.throwIfAborted();
    const file = input.evidence[slot];
    if (!file) throw new LocalizedError('personalReview.missingFiles');
    const { descriptor, blob } = await snapshot(slot, file);
    if (files.some(f => f.sha256 === descriptor.sha256)) throw new LocalizedError('personalReview.duplicate');
    files.push(descriptor);
    snapshots.set(slot, blob);
  }
  signal.throwIfAborted();
  const ticket = await unwrap(boundV1(input.company, 'live').POST('/v1/company/vat_review/uploads', {
    body: { profile_version: input.version, acknowledge: true, files, ...(hosted ? { proof: 'identity', identity_consent: 'selfie-v1' }
      : manual ? { proof: 'manual', vat_number: input.vat } : { proof: 'certificate' }) }, signal,
  }));
  const forms = checkForms(origin, input.company, ticket, files);
  for (const form of forms) {
    signal.throwIfAborted();
    progress(form.slot);
    const data = new FormData();
    for (const [k, v] of Object.entries(form.fields)) data.append(k, v);
    data.append('file', snapshots.get(form.slot)!, 'document');
    snapshots.delete(form.slot);
    // Materialize a single multipart body at a time. WebKit under network inspection can drop
    // file-backed parts during fetch. Let the browser generate both the boundary and its header.
    const multipart = new Response(data);
    const body = await multipart.arrayBuffer();
    try {
      const response = await fetch(form.url, { method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': multipart.headers.get('Content-Type')! }, referrerPolicy: 'no-referrer', body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) });
      if (!response.ok) throw new LocalizedError('personalReview.interrupted');
    } finally { new Uint8Array(body).fill(0); }
  }
  signal.throwIfAborted();
  progress('submitting');
  await changeReview(input.company, ticket.id, 'submit', signal);
}

/** Match the exact session context before using a one-use link. Never accept a browser verdict. */
export function identityStep(company: string, version: number, id: string, result: ReviewState) {
  const fail = () => new LocalizedError('personalReview.mismatch');
  if (result.object !== 'vat_review' || result.company !== company || result.profile_version !== version || result.id !== id ||
      result.enabled !== true || result.identity_available !== true) throw fail();
  if (result.status === 'verified' || result.status === 'rejected') {
    if (result.capture_url !== undefined || result.can_withdraw !== false || result.identity_started || result.identity_pending || result.expires_at !== null) throw fail();
    return { status: 'finished' } as const;
  }
  if (result.status !== 'pending' || result.identity_pending !== true || result.identity_started !== true ||
      result.can_withdraw !== true || !result.expires_at || !(Date.parse(result.expires_at) > Date.now())) throw fail();
  const url = result.capture_url;
  if (url === undefined) return { status: 'processing' } as const;
  if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\/verify\.stripe\.com\/start\/[A-Za-z0-9_=-]+(?:#[A-Za-z0-9_=-]+)?$/.test(url)) {
    throw new LocalizedError('personalReview.destinationError');
  }
  return { status: 'capture', url } as const;
}

export async function continueIdentity(company: string, version: number, id: string, signal: AbortSignal) {
  const result = await unwrap(boundV1(company, 'live').POST('/v1/company/vat_review', {
    body: { id, action: 'identify' }, cache: 'no-store', signal,
  }));
  signal.throwIfAborted();
  const next = identityStep(company, version, id, result);
  if (next.status === 'capture') {
    const link = document.createElement('a');
    link.href = next.url;
    link.rel = 'noreferrer noopener';
    link.referrerPolicy = 'no-referrer';
    link.click();
  }
  return next.status;
}
