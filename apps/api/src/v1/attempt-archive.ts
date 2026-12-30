import type { TransmissionAttempt } from '@openfatture/providers/attempts';

export function attemptOutcome(attempt: TransmissionAttempt) {
  const type = attempt.state === 'delivered' ? 'RC' : attempt.state === 'not_delivered' ? 'MC' :
    attempt.state === 'rejected' ? 'NS' : undefined;
  return type && attempt.notifications.find(notice => notice.type === type);
}

/** Refer to one reconciled pair only. Never hand out working XML, a provider-signed variant or a path supplied by a caller. */
export function archivePair(a: TransmissionAttempt) {
  const notice = attemptOutcome(a);
  const sha = /^[a-f0-9]{64}$/;
  const prepared = a.prepared;
  if (a.adapter !== 'sdi-direct' || !notice || a.notifications.length !== 1 || !a.file_name || !notice.file_name ||
      !a.file_name.endsWith('.xml') || !notice.file_name.startsWith(a.file_name.slice(0, -4) + '_' + notice.type + '_') ||
      !a.sdi_id || a.provider_signs || a.hash_mismatch || a.operator_alarm || !prepared || !sha.test(prepared.sha256) ||
      !sha.test(notice.xml.sha256) || !Number.isSafeInteger(prepared.bytes) || prepared.bytes <= 0 ||
      !Number.isSafeInteger(notice.xml.bytes) || notice.xml.bytes <= 0) return null;
  return {
    invoice: { artifact: a.state === 'rejected' ? 'rejected' as const : 'fiscal_original' as const,
      file_name: a.file_name, bytes: prepared.bytes, sha256: prepared.sha256 },
    receipt: { artifact: 'receipt' as const, file_name: notice.file_name, bytes: notice.xml.bytes, sha256: notice.xml.sha256 },
  };
}
