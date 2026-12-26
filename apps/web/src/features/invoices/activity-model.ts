import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { byteDigest, canonical } from '@/lib/checksum';
import type { Invoice, Transmission } from './model';
import type { Payment } from './payment-form';

export type Message = components['schemas']['Communication'];
export type Preview = components['schemas']['CommunicationPreview'];
export type Selection = components['schemas']['CommunicationPreviewRequest'];
export type Report = components['schemas']['CommunicationObservationRequest'];
export type Outcome = Report['status'];
export type Draft = components['schemas']['CommunicationDraft'];
export type Kind = Selection['kind'];
export type Scope = { company: string; live: boolean; invoice?: string };
export const changed = () => new LocalizedError('direct.changed');
const hash = /^[a-f0-9]{64}$/;
export function validate(row: Preview | Message, scope: Scope, kind: Kind) {
  if (row.company !== scope.company || row.livemode !== scope.live || (scope.invoice && row.invoice !== scope.invoice) ||
      !/^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.invoice) || row.kind !== kind || row.automatic_delivery !== false) throw changed();
  const content = row.content;
  if (content && (!content.recipient || !content.subject || !content.body || /[\p{C}]/u.test(content.subject + content.recipient) ||
      (content.attach_pdf !== (kind === 'courtesy')) || (!row.livemode && !/^customer\+[0-9a-f]{24}@example\.invalid$/.test(content.recipient)))) throw changed();
  if (row.object === 'communication_preview') {
    if (row.blocked ? content || row.review_token : !content || !hash.test(row.review_token ?? '')) throw changed();
    return;
  }
  if (row.object !== 'communication' || !content || !/^msg_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.id) || row.delivery_verified !== false ||
      row.version !== row.observations.length + 1 || row.status !== (row.observations.at(-1)?.status ?? (row.livemode ? 'prepared' : 'captured')) ||
      row.observations.some((o, n) => o.version !== n + 2 || !valid(o.created)) || !valid(row.created)) throw changed();
}

const valid = (at: string) => Number.isFinite(Date.parse(at));
export function nextSteps(status: Message['status']): Outcome[] {
  switch (status) {
    case 'prepared': case 'captured': return ['sent', 'cancelled', 'failed'];
    case 'sent': return ['delivered', 'failed', 'bounced', 'complaint'];
    case 'delivered': return ['complaint'];
    default: return [];
  }
}

export function samePreview(row: Message, expected: Preview, subject: string) {
  return row.actor.type === 'user' && row.actor.id === subject && row.language === expected.language &&
    row.day === expected.day && row.number === expected.number && canonical(row.content) === canonical(expected.content);
}

export async function verifiedDraft(file: Draft, row: Message) {
  if (file.object !== 'communication_draft' || file.livemode !== true || !row.livemode || row.status !== 'prepared' ||
      file.company !== row.company || file.invoice !== row.invoice || file.id !== row.id || file.file_name !== row.id + '.eml' ||
      file.bytes <= 0 || file.bytes > 5_960_000 || !hash.test(file.sha256) ||
      (row.content.attach_pdf ? !hash.test(file.attachment_sha256 ?? '') : file.attachment_sha256 !== null) ||
      !file.eml.startsWith('X-Unsent: 1\r\nTo: ' + row.content.recipient + '\r\nSubject: ') ||
      !file.eml.endsWith('\r\n') || /[^\x20-\x7E\r\n]/.test(file.eml) || /\r(?!\n)|(?<!\r)\n/.test(file.eml)) throw changed();
  const headers = file.eml.split('\r\n\r\n', 1)[0]!;
  if (headers.split('\r\n').some((line, i) => i > 2 && !/^(?: =\?UTF-8\?B\?|MIME-Version: |Content-Type: |Content-Transfer-Encoding: )/.test(line))) throw changed();
  const bytes = new TextEncoder().encode(file.eml);
  if (file.bytes !== bytes.byteLength || await byteDigest(bytes) !== file.sha256) throw changed();
  return new Blob([bytes], { type: 'message/rfc822' });
}

type Milestone = 'finalized' | 'queued' | 'dispatch' | 'accepted' | 'ack' | 'outcome' | 'message' | 'observed' | 'payment';
export type Entry = {
  key: string; at: string; step: Milestone; attempt?: Transmission; message?: Message; observation?: Message['observations'][number];
  payment?: Payment;
};

/** Sort by observed instants. A bookkeeping or reported civil date is printed separately, never converted into a fictional time. */
export function chronology(invoice: Pick<Invoice, 'finalized_at'>, attempts: Transmission[], messages: Message[], payments: Payment[]) {
  const entries: Entry[] = [];
  if (invoice.finalized_at) entries.push({ step: 'finalized', key: 'finalized', at: invoice.finalized_at });
  for (const attempt of attempts) {
    const evidence = attempt.evidence;
    const add = (step: Milestone, at?: string | null) => {
      if (at) entries.push({ step, at, attempt, key: step + '-' + attempt.number });
    };
    add('queued', attempt.created);
    add('dispatch', evidence?.dispatch_started_at);
    add('accepted', evidence?.provider_accepted_at);
    add('ack', evidence?.sdi_acknowledged_at);
    add('outcome', evidence?.outcome_observed_at);
  }
  for (const message of messages) {
    entries.push({ step: 'message', key: message.id, at: message.created, message });
    for (const observation of message.observations) {
      entries.push({ step: 'observed', key: message.id + '-' + observation.version, at: observation.created, message, observation });
    }
  }
  for (const payment of payments) entries.push({ step: 'payment', at: payment.created, key: payment.id, payment });
  if (entries.some(entry => !valid(entry.at))) throw changed();
  return entries.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
