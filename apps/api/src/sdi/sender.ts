import { createHash, randomInt } from 'node:crypto';
import { childAt, fileNamePrefix, located, parseXml, prepareXml, textAt } from '@openfatture/fatturapa';
import { applySubmitOutcome, type ArtifactRef, type TransmissionAttempt } from '@openfatture/providers';
import type { Key } from '@openfatture/storage';
import { renderKey } from '../artifacts.js';
import { commitTransmission, lastLineFailures } from '../handlers/provider-worker.js';
import { checkAdjustment, fenceOriginal, requireOriginal } from '../v1/invoice-notes.js';
import { documentOf, entityOf, fenceDirectBinding, invoiceRecordSchema, UnitOfWorkConflict } from '../repo/index.js';
import { SDI_ACTOR, type SdiLedger } from '../repo/sdi-direct.js';
import { reconcile } from './reconcile.js';
import { validDirectXml } from './schema.js';
import { MAX_FILE_BYTES, type RiceviFileResult } from './soap.js';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const progressive = () => Array.from({ length: 5 }, () => randomInt(36).toString(36)).join('').toUpperCase();

export interface SendPorts {
  readonly transmitter: string;
  readonly canonical: (key: string) => Promise<Uint8Array>;
  readonly archive: (ref: ArtifactRef, bytes: Uint8Array) => Promise<void>;
  /** Load and verify the mTLS credentials and prepare the request. Only the returned function may make a call. */
  readonly prepare: (name: string, bytes: Uint8Array) => Promise<() => Promise<RiceviFileResult>>;
  readonly now?: () => Date;
  readonly progressive?: () => string;
}

/** Never retry RiceviFile. An indeterminate result leaves the attempt in reconciliation for an authenticated callback. */
export async function dispatch(ledger: SdiLedger, key: Key, ports: SendPorts) {
  const found = await ledger.jobs.job(key);
  if (!found || found.job.state === 'done') return;
  const { scope } = found;
  if (scope.mode !== 'live' || found.job.kind !== 'send' || found.job.events || found.job.notification) throw new Error('Not a live SdI job');
  const now = ports.now ?? (() => new Date());
  const job = await ledger.jobs.claim(scope, found.job, now());
  if (!job) return;
  const { invoice, attempts, stored } = await ledger.load(scope, job.invoice, job.attempt);
  const current = stored.attempt;
  if (current.state !== 'queued' || current.prepared || current.file_name || current.sdi_id || current.provider_signs || current.operator_alarm ||
      current.number !== attempts.length || attempts.slice(0, -1).some(({ attempt }) =>
        attempt.operator_alarm || !(attempt.state === 'rejected' || (attempt.state === 'failed' && attempt.failure === 'provider_rejected')))) {
    throw new Error('Unsafe production attempt');
  }
  const failClosed = async () => {
    const at = now();
    const refused = applySubmitOutcome(current, { kind: 'rejected', issues: [{
      code: 'sdi_preflight', source: 'provider', message: { en: 'Production preflight failed. The file was held for review.', it: 'Verifica preliminare non superata. Il file è in attesa di controllo.' },
    }] }, at);
    await commitTransmission(ledger.jobs.unitOfWork(scope, SDI_ACTOR), scope, invoice, attempts, stored,
      [{ attempt: { ...refused, operator_alarm: true } }], at, job);
    console.error(JSON.stringify({ event: 'sdicoop.preflight_failed' }));
  };
  const bound = await ledger.repository.directBinding(scope);
  const artifact = invoice.artifacts?.canonical;
  if (!bound || invoice.status !== 'submitting' || invoice.sdi?.phase !== 'queued' || !invoice.numbering || !artifact ||
      artifact.downloaded_at || artifact.key !== renderKey(scope.company, true, artifact.sha256) || artifact.bytes > MAX_FILE_BYTES ||
      !/^\d{11}$/.test(ports.transmitter)) return failClosed();
  const document = documentOf(invoice);
  // A receipt on the original could have raised an operator alarm between queueing and dispatch.
  if ((document.type !== 'invoice') !== !!invoice.origin_invoice) return failClosed();
  const linked = invoice.origin_invoice ? await ledger.repository.entity(scope, 'INV', invoice.origin_invoice) : undefined;
  if (invoice.origin_invoice && !linked) return failClosed();
  const source = linked ? entityOf(invoiceRecordSchema, linked) : undefined;
  if (source) {
    try {
      requireOriginal(source, bound.profile.profile);
      checkAdjustment(source, document, document.type === 'credit_note' ? 'credit_note' : 'debit_note', 'it');
    } catch { return failClosed(); }
  }
  const expected = { invoice: document, number: invoice.numbering.number, date: document.date, mode: 'live' as const, profile: bound.profile.profile };
  const original = await ports.canonical(artifact.key);
  if (original.length !== artifact.bytes || (await lastLineFailures(original, { ...expected, sha256: artifact.sha256 })).length) return failClosed();
  const prefix = fileNamePrefix({ country: 'IT', id: ports.transmitter });
  for (let n = 0; n < 8; n++) {
    const progressivo_invio = (ports.progressive ?? progressive)();
    const fileName = prefix + '_' + progressivo_invio + '.xml';
    const bytes = Buffer.from(await prepareXml(original, { kind: 'self', transmitter_tax_code: ports.transmitter, progressivo_invio }));
    const sha256 = digest(bytes);
    if (bytes.length > MAX_FILE_BYTES || (await lastLineFailures(bytes, { ...expected, sha256 })).length ||
        !(await validDirectXml(bytes, now(), 'outgoing'))) return failClosed();
    const root = await parseXml(bytes);
    const transmission = childAt(located(root), 'FatturaElettronicaHeader', 'DatiTrasmissione');
    if (root.attributes?.versione !== 'FPR12' || textAt(transmission, 'FormatoTrasmissione') !== 'FPR12' ||
        textAt(transmission, 'ProgressivoInvio') !== progressivo_invio || textAt(transmission, 'IdTrasmittente', 'IdPaese') !== 'IT' ||
        textAt(transmission, 'IdTrasmittente', 'IdCodice') !== ports.transmitter) return failClosed();
    const sendOnce = await ports.prepare(fileName, bytes);
    const prepared = { key: 'prepared/' + scope.company + '/' + sha256 + '.xml', sha256, bytes: bytes.length, content_type: 'application/xml' };
    await ports.archive(prepared, bytes);
    const at = now();
    const pending: TransmissionAttempt = {
      ...current, prepared, file_name: fileName, state: 'reconciling', provider_state: 'dispatch_started', dispatch_started_at: at.toISOString(),
      operator_alarm: true, reconcile_attempts: 1, updated_at: at.toISOString(),
    };
    const unit = ledger.jobs.unitOfWork(scope, SDI_ACTOR);
    fenceDirectBinding(unit, scope, bound);
    if (source) fenceOriginal(unit, scope, source);
    ledger.reserve(unit, { scope, invoice: invoice.id, number: current.number, fileName, sha256 });
    try {
      // Finishes the fenced job BEFORE crossing the network. A crash here must never resubmit this invoice.
      await commitTransmission(unit, scope, invoice, attempts, stored, [{ attempt: pending }], at, job);
    } catch (error) {
      if (error instanceof UnitOfWorkConflict && error.labels.length === 1 && error.labels[0] === 'sdi_filename') continue;
      throw error;
    }
    let result: RiceviFileResult;
    try { result = await sendOnce(); } catch {
      console.error(JSON.stringify({ event: 'sdicoop.unknown_result' }));
      return;
    }
    if (result.kind !== 'response' || (!result.errore && !/^[1-9]\d{0,11}$/.test(result.identificativoSdI))) {
      console.error(JSON.stringify({ event: 'sdicoop.unknown_result' }));
      return;
    }
    await reconcile(ledger, fileName, sha256, result.errore ? { kind: 'refused', error: result.errore } :
      { kind: 'accepted', sdiId: result.identificativoSdI, receivedAt: now().toISOString() }, now());
    return;
  }
  throw new Error('SdI filename allocation conflict');
}
