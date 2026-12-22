/** Recover one authenticated, signed outcome. No sender, direct ledger writes or operator-provided XML. */
import { createHash } from 'node:crypto';
import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import type { S3Client } from '@aws-sdk/client-s3';
import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { z } from 'zod';
import type { KeyValueStore } from '@openfatture/storage';
import { ACCOUNT_ID, COMPANY_ID, keys } from '../../apps/api/src/repo/index.js';
import type { SdiLedger } from '../../apps/api/src/repo/sdi-direct.js';
import { inspectDelivery } from '../../apps/api/src/sdi/receipts.js';
import { decodeTransport, receiptObjects } from '../../apps/sdi-gateway/src/gateway.js';
import { S3InboxStore } from '../../apps/sdi-gateway/src/s3-store.js';
import type { Profile, recoveryTargets } from './channel.js';
import { heldNotification, readChecked } from './held.js';
import { ensure } from './identity.js';

const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const receiptReview = z.strictObject({
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID),
  receivedAt: z.iso.datetime({ precision: 3 }), sdiId: z.string().regex(/^[1-9]\d{0,11}$/),
  invoiceSha256: hex, outcome: z.enum(['RC', 'MC', 'NS']),
});
type Review = z.infer<typeof receiptReview>;
type Targets = ReturnType<typeof recoveryTargets>;
type Ports = {
  s3: Pick<S3Client, 'send'>; lambda: Pick<LambdaClient, 'send'>; sqs: Pick<SQSClient, 'send'>;
  ledger: Pick<SdiLedger, 'sentFile' | 'load'>; kv: Pick<KeyValueStore, 'get'>;
};

async function association(review: Review, fileName: string, receiptHash: string, { ledger, kv }: Ports) {
  const file = await ledger.sentFile(fileName, review.invoiceSha256);
  const { scope, invoice, number } = file;
  ensure(scope.mode === 'live' && scope.account === review.account && scope.company === review.company, 'Receipt belongs to another workspace');
  const company = await kv.get(keys.company(scope));
  ensure(company?.account === scope.account && company.sandbox_only !== true, 'Missing or ineligible live company');
  const expected = { account: scope.account, company: scope.company, invoice, number, sha256: review.invoiceSha256, fileName, sdiId: review.sdiId };
  // Only an already identified submission can be recovered here. The normal worker owns new claims.
  for (const key of [keys.pointer('SDIID', 'sdicoop', 'prod', review.sdiId), keys.pointer('PREF', 'sdicoop', 'prod', fileName)]) {
    const row = await kv.get(key);
    ensure(row && Object.entries(expected).every(([k, v]) => row[k] === v), 'Missing or inconsistent SdI association');
  }
  const { stored: { attempt, version } } = await ledger.load(scope, invoice, number);
  ensure(attempt.sdi_id === review.sdiId && attempt.prepared?.sha256 === review.invoiceSha256 && attempt.file_name === fileName &&
    !attempt.provider_signs && !attempt.test_scenario && attempt.adapter === 'sdi-direct', 'Receipt does not match the live attempt');
  const event = 'sdicoop:' + review.outcome + ':' + review.sdiId;
  const finalState = { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' }[review.outcome];
  if (attempt.state === finalState && attempt.applied.includes(event) &&
    attempt.notifications.some(n => n.dedupe_key === event && n.xml.sha256 === receiptHash)) return undefined;
  ensure(attempt.state === 'submitted' && !attempt.applied.includes(event) && !attempt.notifications.length, 'Review conflicting or incomplete attempt');
  return { invoice, number, version };
}

export async function recoverReceipt(
  profile: Profile, target: Targets, review: Review, ports: Ports, approval?: string, now = new Date(),
) {
  const { bucket, kmsKey, verifier, queue } = target;
  const { arrival, hold, wire } = await heldNotification(ports.s3, profile, bucket, kmsKey, review.receivedAt, now);
  const receipt = decodeTransport(arrival.service, wire, arrival.headers, arrival.duplicateHeader, 'prod');
  ensure(receipt.service === 'TrasmissioneFatture' && receipt.attachments.length === 1 &&
    BigInt(receipt.identificativoSdI).toString() === review.sdiId, 'Unexpected notification');
  const { parts, manifest } = receiptObjects(receipt, arrival);
  const objects = [...parts, manifest];
  const delivery = await inspectDelivery(manifest.key, {
    pins: String(profile.context.sdiProdPeerSha256), providerContext: arrival.providerContext,
    read: async (key, limit) => {
      const object = objects.find(o => o.key === key);
      ensure(object && object.data.length <= limit, 'Unexpected receipt object');
      return object.data;
    },
    verify: async (bytes, receivedAt) => {
      const result = await ports.lambda.send(new InvokeCommand({
        FunctionName: verifier, InvocationType: 'RequestResponse',
        Payload: Buffer.from(JSON.stringify({ receivedAt, xml: bytes.toString('base64') })),
      }));
      return !result.FunctionError && result.StatusCode === 200 && !!result.Payload &&
        JSON.parse(Buffer.from(result.Payload).toString('utf8'))?.valid === true;
    },
  }, now);
  ensure(delivery.kind === 'receipt' && delivery.message.type === review.outcome &&
    delivery.message.sdi_id === review.sdiId && delivery.hash === review.invoiceSha256, 'Signed outcome differs from the review');
  const match = await association(review, delivery.fileName, delivery.message.xml.sha256, ports);
  const summary = { outcome: review.outcome, receivedAt: arrival.receivedAt };
  if (!match) return { ...summary, status: 'already_applied' as const };

  // Bind the dry run to the immutable capture, signed bytes, destination and current attempt version.
  const digest = createHash('sha256').update(JSON.stringify({ target, review, hold, match })).update(manifest.data).digest('hex');
  if (approval === undefined) return { ...summary, status: 'ready' as const, digest };
  ensure(hex.safeParse(approval).success && approval === digest, 'Preview this exact receipt and attempt before recovery');

  const store = new S3InboxStore(bucket, kmsKey, ports.s3, arrival.providerContext);
  for (const object of objects) {
    await store.putImmutable(object);
    // A previous attempt may have completed an immutable write. Never enqueue on a different first writer.
    const stored = await readChecked(ports.s3, { Bucket: bucket, ExpectedBucketOwner: profile.account }, object.key, object.data.length, kmsKey);
    ensure(stored.equals(object.data), 'Existing receipt object differs from the reviewed bytes');
  }
  const sent = await ports.sqs.send(new SendMessageCommand({ QueueUrl: queue, MessageBody: JSON.stringify({ key: manifest.key }) }));
  ensure(sent.MessageId, 'Queue acceptance is uncertain. Check the original attempt before retrying');
  return { ...summary, status: 'queued' as const };
}
