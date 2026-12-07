/**
 * The stream router (plan §4.4, ARCH-04, ADR-0028): the Ledger stream's only consumer. Its event-source mapping
 * (infra/src/events.ts) admits only `INSERT` records of outbox items in a mode partition (repo/stream-filter.ts), in
 * shard order, in batches. For each record:
 * - `EVT#`: fan out one `DLV#` per subscribed endpoint (none before PR-41) and mark the event dispatched;
 * - `AUD#`: append the record to the day's audit buffer and mark it dispatched;
 * - `JOB#`: send its key to the Outbox (consumed from PR-35); `DLV#`: to `WebhookDeliveries` (PR-41).
 * Every step is idempotent, so a retried batch repeats nothing but SQS fast-path messages, which their consumers
 * deduplicate by the item's state. The first failure fails the invocation: Lambda bisects the batch, retries up to 10
 * times for at most 6 hours, then sends the record's position to `StreamFailures`, and the scheduler's sweep still
 * dispatches its event or audit record (`UNDISP#`). Logs name keys and kinds, never an item's content.
 */
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { outboxFromEnv, streamOutboxRecord, type Outbox, type QueueMessage } from '../repo/outbox.js';

export interface RouterDeps {
  outbox: Outbox;
  send: (message: QueueMessage) => Promise<void>;
  log?: (entry: Record<string, unknown>) => void;
}

export interface RouteReport { dispatched: number; already: number; queued: number; deferred: number; ignored: number }

/** Routes a batch in order; throws on the first record that fails, after logging its position. */
export async function route(deps: RouterDeps, records: readonly DynamoDBRecord[]): Promise<RouteReport> {
  const log = deps.log ?? (entry => console.log(JSON.stringify(entry)));
  const report: RouteReport = { dispatched: 0, already: 0, queued: 0, deferred: 0, ignored: 0 };
  for (const change of records) {
    const position = { eventID: change.eventID, sequence: change.dynamodb?.SequenceNumber };
    try {
      const outbox = streamOutboxRecord(change as Parameters<typeof streamOutboxRecord>[0]);
      if (!outbox) {
        // Only possible if the mapping's filter changed: nothing of the record is logged but its position.
        report.ignored++;
        log({ level: 'error', msg: 'router.unexpected_record', eventName: change.eventName, ...position });
        continue;
      }
      if (outbox.kind === 'event' || outbox.kind === 'audit') {
        report[await deps.outbox.dispatch(outbox)]++;
        continue;
      }
      const message = deps.outbox.message(outbox);
      if (!message) { report.deferred++; continue; }
      await deps.send(message);
      report.queued++;
    } catch (error) {
      log({ level: 'error', msg: 'router.record_failed', error: error instanceof Error ? error.name : 'Error', detail: error instanceof Error ? error.message.slice(0, 300) : undefined, ...position });
      throw error;
    }
  }
  log({ level: 'info', msg: 'router.batch', records: records.length, ...report });
  return report;
}

/** SendMessage to the queue a message names; the URLs come from the stack (OUTBOX_QUEUE_URL, WEBHOOK_DELIVERIES_QUEUE_URL). */
export function sqsSender(sqs: Pick<SQSClient, 'send'>, env: NodeJS.ProcessEnv): RouterDeps['send'] {
  const urls = { outbox: env.OUTBOX_QUEUE_URL, deliveries: env.WEBHOOK_DELIVERIES_QUEUE_URL };
  if (!urls.outbox || !urls.deliveries) throw new Error('OUTBOX_QUEUE_URL and WEBHOOK_DELIVERIES_QUEUE_URL are required');
  return async message => {
    await sqs.send(new SendMessageCommand({ QueueUrl: urls[message.queue], MessageBody: message.body, DelaySeconds: message.delaySeconds }));
  };
}

let deps: RouterDeps | undefined;
export const handler = async (event: DynamoDBStreamEvent): Promise<void> => {
  deps ??= { outbox: outboxFromEnv(process.env), send: sqsSender(new SQSClient({}), process.env) };
  await route(deps, event.Records);
};
