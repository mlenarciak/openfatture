import { applyEvent, type ProviderEvent, type SdiMessage, type TransmissionAttempt } from '@openfatture/providers';
import { commitTransmission } from '../handlers/provider-worker.js';
import { UnitOfWorkConflict } from '../repo/index.js';
import { SDI_ACTOR, type SdiLedger, type SentFile } from '../repo/sdi-direct.js';
import type { ERRORI } from './soap.js';

export type Evidence =
  | { kind: 'accepted'; sdiId: string; receivedAt: string }
  | { kind: 'refused'; error: keyof typeof ERRORI }
  | { kind: 'receipt'; message: SdiMessage; receivedAt: string };

export type ArchiveOutcome = (file: SentFile, receipt: SdiMessage) => Promise<SdiMessage>;
export async function reconcile(ledger: SdiLedger, fileName: string, hash: string, evidence: Evidence, now = new Date(), archive?: ArchiveOutcome): Promise<'applied' | 'duplicate'> {
  const file = await ledger.sentFile(fileName, hash);
  const { scope } = file;
  for (let run = 0; ; run++) {
    const { invoice, attempts, stored } = await ledger.load(scope, file.invoice, file.number);
    const current = stored.attempt;
    if (current.prepared?.sha256 !== hash || current.file_name !== fileName || current.test_scenario || current.provider_signs ||
        !['reconciling', 'submitted', 'delivered', 'not_delivered', 'rejected', 'failed'].includes(current.state)) throw new Error('Invalid association with SdI file');
    let next: TransmissionAttempt;
    let notification: ProviderEvent | undefined;
    if (evidence.kind === 'refused') {
      if (current.state === 'failed' && current.provider_state === evidence.error) return 'duplicate';
      if (current.state !== 'reconciling' || current.sdi_id) throw new Error('Conflicting SdI refusal');
      next = {
        ...current, state: 'failed', provider_state: evidence.error, failure: 'provider_rejected', operator_alarm: false,
        updated_at: now.toISOString(), issues: [{ code: evidence.error, source: 'sdi',
          message: { it: 'Lo SdI ha rifiutato il file in fase di invio.', en: 'SdI refused the file at submission.' } }],
      };
    } else {
      const sdiId = evidence.kind === 'accepted' ? evidence.sdiId : evidence.message.sdi_id;
      if (current.sdi_id && current.sdi_id !== sdiId) throw new Error('SdI ID changed');
      if (evidence.kind === 'receipt' && (evidence.message.hash !== hash || !evidence.message.file_name.startsWith(fileName.slice(0, -4) + '_'))) throw new Error('Receipt identity mismatch');
      if (current.state === 'failed') throw new Error('Receipt for refused file requires review');
      const ref = { adapter: 'sdi-direct' as const, file_name: fileName, sdi_id: sdiId };
      const base = { adapter: ref.adapter, ref, occurred_at: evidence.receivedAt };
      const event: ProviderEvent = evidence.kind === 'accepted'
        ? { ...base, type: 'outbound.state', state: 'submitted', provider_status: 'submitted', dedupe_key: 'sdicoop:accepted:' + sdiId }
        : { ...base, type: 'outbound.message', message: evidence.message, dedupe_key: 'sdicoop:' + evidence.message.type + ':' + sdiId };
      const final = ['delivered', 'not_delivered', 'rejected'].includes(current.state);
      if (final && evidence.kind === 'receipt' && !current.notifications.some(n => n.dedupe_key === event.dedupe_key && n.xml.sha256 === evidence.message.xml.sha256)) {
        throw new Error('Conflicting final SdI outcome');
      }
      await ledger.identify(file, sdiId);
      // A receipt can win the race with the synchronous SOAP answer. Never regress its final outcome.
      if (final || current.applied.includes(event.dedupe_key)) return 'duplicate';
      if (archive && event.type === 'outbound.message') notification = { ...event, message: await archive(file, event.message) };
      next = { ...applyEvent(current, notification ?? event), ref, provider_state: evidence.kind === 'receipt' ? evidence.message.type : 'submitted' };
      if (evidence.kind === 'receipt') notification ??= event;
    }
    try {
      await commitTransmission(ledger.jobs.unitOfWork(scope, SDI_ACTOR), scope, invoice, attempts, stored,
        [{ attempt: next, ...(notification ? { notification } : {}) }], now);
      return 'applied';
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict) || !error.labels.includes('version') || run >= 3) throw error;
    }
  }
}
