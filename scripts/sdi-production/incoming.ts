/** Operator-only. Input is an authenticated arrival. Only an existing gateway manifest may be queued.
 * No document data, company or recipient identifier is printed. The consumer revalidates the bytes and binding. */
import { createHash } from 'node:crypto';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { z } from 'zod';
import type { KeyValueStore } from '@openfatture/storage';
import { ACCOUNT_ID, COMPANY_ID, keys, tenantScope, type Repository } from '../../apps/api/src/repo/index.js';
import { receivedId, type Incoming } from '../../apps/api/src/repo/sdi-direct.js';
import { inspectDelivery } from '../../apps/api/src/sdi/receipts.js';
import { decodeTransport, receiptObjects } from '../../apps/sdi-gateway/src/gateway.js';
import { intakePrefix } from '../../apps/sdi-gateway/src/intake.js';
import type { Profile, incomingTargets } from './channel.js';
import { readArrival, readChecked, type Reader } from './held.js';
import { ensure, OperatorError } from './identity.js';

const service = 'RicezioneFatture' as const;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const incomingReview = z.strictObject({
  day: z.iso.date(), arrivalSha256: hex, account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID),
  sdiId: z.string().regex(/^[1-9]\d{0,11}$/), authorityAtReceipt: z.literal(true), evidenceSha256: hex,
});
type Review = z.infer<typeof incomingReview>;
type Targets = ReturnType<typeof incomingTargets>;
type Ports = { s3: Reader; kv: Pick<KeyValueStore, 'get'>; repo: Pick<Repository, 'companyRecord' | 'directBinding' | 'read'> };
export const incomingStatus = z.enum(['invalid_capture', 'decode_failed', 'unsupported_container', 'missing_manifest', 'invalid_manifest',
  'channel_mismatch', 'unroutable_buyer', 'unclaimed_buyer', 'inactive_buyer', 'conflict', 'recorded', 'pending']);
type Status = z.infer<typeof incomingStatus>;
type Finding = { status: Status; receivedAt: string | null; processed?: { company: string; account: string; sdiId: string }; reference?: {
  company: string; account: string; companyVersion: number; profileVersion: number; sdiId: string; key: string; manifestSha256: string;
} };
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const absent = (error: unknown) => error instanceof Error && error.name === 'NoSuchKey';

/** Verify a private incoming pointer against both original attachments. No global pointer is a read permission. */
async function association(invoice: Incoming, { repo, kv }: Ports, manifestKey: string, manifestSha256: string): Promise<Omit<Finding, 'receivedAt'>> {
  const { vat, sdiId, file, metadata, fileName } = invoice;
  const claim = await kv.get(keys.vatClaim(vat));
  if (!claim || typeof claim.company !== 'string' || claim.owner !== claim.company || !COMPANY_ID.test(claim.company)) return { status: 'unclaimed_buyer' };
  const company = await repo.companyRecord(claim.company);
  if (!company || company.sandbox_only) return { status: 'inactive_buyer' };
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
  const pointer = await kv.get(keys.pointer('SDIID', 'sdicoop_in', 'prod', sdiId));
  if (pointer && (pointer.company !== scope.company || pointer.account !== scope.account || pointer.sha256 !== file.sha256 ||
      pointer.fileName !== fileName)) return { status: 'conflict' };
  const record = await repo.read(scope, keys.entity(scope, 'RIN', receivedId(sdiId)));
  if (record) {
    const mt = record.metadata;
    const matches = pointer && record.sdi_id === sdiId && record.id === receivedId(sdiId) && record.livemode === true &&
      record.sha256 === file.sha256 && record.file_name === fileName && mt && typeof mt === 'object' &&
      'sha256' in mt && mt.sha256 === metadata.sha256;
    return matches ? { status: 'recorded', processed: { account: scope.account, company: scope.company, sdiId } } : { status: 'conflict' };
  }
  const bound = await repo.directBinding(scope);
  if (!bound || bound.vat !== vat || bound.company.version !== company.version) return { status: 'inactive_buyer' };
  return { status: 'pending', reference: { account: scope.account, company: scope.company, companyVersion: bound.company.version,
    profileVersion: bound.profile.version, key: manifestKey, manifestSha256, sdiId } };
}

async function inspect(profile: Profile, target: Targets, day: string, digest: string, ports: Ports, now: Date): Promise<Finding> {
  const { bucket, kmsKey } = target;
  let arrival, wire;
  try {
    const source = await readArrival(ports.s3, profile, bucket, service, day, digest, now, kmsKey);
    arrival = source.arrival;
    wire = await source.body();
  } catch (error) {
    if (!(error instanceof OperatorError || error instanceof z.ZodError || error instanceof SyntaxError || absent(error))) throw error;
    return { status: 'invalid_capture', receivedAt: null };
  }
  const { receivedAt } = arrival;
  let receipt;
  try { receipt = decodeTransport(service, wire, arrival.headers, arrival.duplicateHeader, 'prod'); }
  catch { return { status: 'decode_failed', receivedAt }; }
  if (receipt.operation !== 'RiceviFatture' || receipt.attachments.length !== 2) return { status: 'decode_failed', receivedAt };
  if (!/\.xml$/i.test(receipt.attachments[0]!.name)) return { status: 'unsupported_container', receivedAt };
  const { manifest } = receiptObjects(receipt, arrival);
  const common = { Bucket: bucket, ExpectedBucketOwner: profile.account };
  let incoming, manifestSha256;
  try {
    const bytes = await readChecked(ports.s3, common, manifest.key, 65536, kmsKey);
    manifestSha256 = sha(bytes);
    // Duplicate wire arrivals can refer to an earlier immutable manifest. Inspect under its own
    // receiving timestamp, pinned peer, attachment hashes and schema calendar.
    const delivery = await inspectDelivery(manifest.key, {
      pins: String(profile.context.sdiProdPeerSha256), providerContext: arrival.providerContext,
      ...(typeof profile.context.sdiRecipientCode === 'string' ? { recipientCode: profile.context.sdiRecipientCode } : {}),
      read: async (key, limit) => key === manifest.key ? bytes : readChecked(ports.s3, common, key, limit, kmsKey),
      verify: async () => false,
    }, now);
    if (delivery.kind !== 'incoming') return { status: 'invalid_manifest', receivedAt };
    incoming = delivery.invoice;
  } catch (error) {
    if (absent(error)) return { status: 'missing_manifest', receivedAt };
    if (error instanceof Error) {
      if ('$metadata' in error || 'code' in error || ['AccessDenied', 'ExpiredToken', 'TimeoutError', 'AbortError'].includes(error.name)) throw error;
      if (error.message === 'Unverified channel code') return { status: 'channel_mismatch', receivedAt };
      if (error.message === 'Unroutable buyer VAT') return { status: 'unroutable_buyer', receivedAt };
      if (error.message === 'Unsupported document container') return { status: 'unsupported_container', receivedAt };
    }
    return { status: 'invalid_manifest', receivedAt };
  }
  return { receivedAt, ...await association(incoming, ports, manifest.key, manifestSha256) };
}

export async function incomingInbox(profile: Profile, target: Targets, day: string, ports: Ports, now = new Date()) {
  const context = profile.context.sdiProviderContext;
  ensure(typeof context === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(context) && z.iso.date().safeParse(day).success &&
    day <= now.toISOString().slice(0, 10), 'Expected a channel and a current or past UTC day');
  const Prefix = intakePrefix(context, service) + 'arrivals/' + day + '/';
  const rows: { arrivalSha256: string; receivedAt: string | null; status: Status }[] = [];
  let token: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await ports.s3.send(new ListObjectsV2Command({
      Bucket: target.bucket, ExpectedBucketOwner: profile.account, Prefix, ContinuationToken: token,
    }));
    for (const { Key } of page.Contents ?? []) {
      ensure(Key && Key.startsWith(Prefix) && /^[a-f0-9]{64}\.json$/.test(Key.slice(Prefix.length)), 'Invalid arrival key');
      const arrivalSha256 = Key.slice(Prefix.length, -5);
      const { receivedAt, status } = await inspect(profile, target, day, arrivalSha256, ports, now);
      rows.push({ arrivalSha256, receivedAt, status });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    ensure(!page.IsTruncated || (token && !seen.has(token)), 'Incomplete incoming inventory');
    if (token) seen.add(token);
  } while (token);
  rows.sort((a, b) => (a.receivedAt ?? '').localeCompare(b.receivedAt ?? '') || a.arrivalSha256.localeCompare(b.arrivalSha256));
  return { day, deadLetters: target.deadLetters, arrivals: rows.length, unresolved: rows.filter(row => row.status !== 'recorded').length, rows };
}

/** A human supplies a private case reference and confirms the preview. The tenant comes solely from
 * the verified VAT claim. The worker always checks the association again before filing the invoice. */
export async function recoverIncoming(profile: Profile, target: Targets, review: Review,
  ports: Ports & { sqs?: Pick<SQSClient, 'send'> }, approval?: string, now = new Date()) {
  const { day, arrivalSha256 } = incomingReview.parse(review);
  const { status, receivedAt, reference, processed } = await inspect(profile, target, day, arrivalSha256, ports, now);
  if (status === 'recorded') {
    ensure(processed?.company === review.company && processed.account === review.account && processed.sdiId === review.sdiId,
      'No pending delivery matches the reviewed buyer and file');
    return { status, receivedAt };
  }
  ensure(status === 'pending' && reference && receivedAt &&
    review.account === reference.account && review.company === reference.company && review.sdiId === reference.sdiId,
    'No pending delivery matches the reviewed buyer and file');
  const digest = sha(JSON.stringify({ review: incomingReview.parse(review), reference, target, channel: profile.context.sdiRecipientCode, receivedAt }));
  if (approval === undefined) return { status: 'ready' as const, receivedAt, digest, deadLetters: target.deadLetters };
  ensure(ports.sqs && hex.safeParse(approval).success && approval === digest, 'Preview the current delivery and buyer before recovery');
  const sent = await ports.sqs.send(new SendMessageCommand({ QueueUrl: target.queue, MessageBody: JSON.stringify({ key: reference.key }) }));
  ensure(sent.MessageId, 'Queue acceptance is uncertain. Check the original delivery before retrying');
  return { status: 'queued' as const, receivedAt };
}
