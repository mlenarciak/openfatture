import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { type Key, type KeyValueStore, type StartKey } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { WORK_SHARDS } from './keys.js';
import { messageBody, messageKey } from './outbox.js';

export function sender(url: string, sqs: Pick<SQSClient, 'send'> = new SQSClient({})) {
  if (!url) throw new Error('WEBHOOK_DELIVERIES_QUEUE_URL is required');
  return async (key: Key, seconds: number) => {
    await sqs.send(new SendMessageCommand({
      QueueUrl: url, MessageBody: messageBody('delivery', key), DelaySeconds: seconds,
    }));
  };
}

/** A missing stream insert, delayed message or interrupted claim is repaired by requeueing its key.
 * Due jobs share the index. They must never reach the webhook consumer. No private payloads go through SQS. */
export async function dueDeliveries(kv: KeyValueStore, send: (key: Key, delay: number) => Promise<void>,
  now: number, stop: () => boolean = () => false) {
  const end = new Date(now).toISOString() + '~';
  let count = 0;
  for (let shard = 0; shard < WORK_SHARDS; shard++) {
    let after: StartKey | undefined;
    do {
      if (stop()) return count;
      const page = await kv.query({ index: 'gsi2', pk: 'DUE#' + shard, sk: { lt: end }, limit: 100, ...(after ? { after } : {}) });
      const keys = page.items.flatMap(row => {
        if (!row.sk.startsWith('DLV#')) return [];
        const message = messageKey(messageBody('delivery', row));
        return message?.kind === 'delivery' ? [message.key] : [];
      });
      for (let i = 0; i < keys.length; i += 8) {
        if (stop()) return count;
        const batch = keys.slice(i, i + 8);
        await Promise.all(batch.map(key => send(key, 0)));
        count += batch.length;
      }
      after = page.next;
    } while (after);
  }
  return count;
}

export function productionSweep(env: NodeJS.ProcessEnv) {
  if (!env.TABLE_NAME || !env.WEBHOOK_DELIVERIES_QUEUE_URL) throw new Error('Missing webhook queue configuration');
  const kv = new DynamoKV({ table: env.TABLE_NAME });
  const send = sender(env.WEBHOOK_DELIVERIES_QUEUE_URL);
  return (now: number, stop: () => boolean) => dueDeliveries(kv, send, now, stop);
}
