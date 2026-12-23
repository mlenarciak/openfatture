import type { SQSEvent, SQSBatchResponse } from 'aws-lambda';
import { kvFromEnv } from '../repo/index.js';
import { messageKey } from '../repo/outbox.js';
import { sender } from '../repo/webhook-queue.js';
import { signingVault } from '../webhooks/secrets.js';
import { deliveryWorker } from '../repo/webhook-delivery.js';

function setup(env: NodeJS.ProcessEnv) {
  if (!env.TABLE_NAME || !env.WEBHOOK_DELIVERIES_QUEUE_URL || !env.WEBHOOK_SIGNING_KEY_ARN) throw new Error('Missing webhook worker configuration');
  return deliveryWorker({
    kv: kvFromEnv(env),
    vault: signingVault(env.WEBHOOK_SIGNING_KEY_ARN),
    retry: sender(env.WEBHOOK_DELIVERIES_QUEUE_URL),
  });
}

export async function handle(worker: ReturnType<typeof deliveryWorker>, input: SQSEvent): Promise<SQSBatchResponse> {
  const batchItemFailures = [];
  for (const record of input.Records) {
    try {
      const job = messageKey(record.body);
      if (!job || job.kind !== 'delivery') throw new Error('Expected a delivery key');
      await worker.run(job.key);
    } catch {
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

let worker: ReturnType<typeof deliveryWorker> | undefined;
export const handler = async (input: SQSEvent) => handle(worker ??= setup(process.env), input);
