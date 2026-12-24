import { randomBytes } from 'node:crypto';
import { todayInRome } from '@openfatture/domain';
import type { KeyValueStore, StartKey } from '@openfatture/storage';
import { CursorCodec, kvFromEnv, Repository, WORK_SHARDS } from '../repo/index.js';
import { duePage } from '../repo/recurring-queue.js';
import { recurringReaders } from '../v1/invoices.js';
import { dueDraft } from '../v1/recurring-work.js';

export const recurringRunner = (kv: KeyValueStore, now: () => Date) => {
  // Recurrence needs only strongly scoped ledger reads, conditional draft writes and the
  // existing outbox. No provider, API secret, file access or invoice renderer is configured.
  // Numbering series checks may paginate within this invocation. These cursors never enter
  // a response or scheduled event, and cannot be reused by an API caller or a later tick.
  const cursor = new CursorCodec(randomBytes(32));
  const storage = { repository: new Repository(kv, { clock: () => now().getTime() }), cursors: async () => cursor };
  const readers = recurringReaders(storage, now);
  const process = (key: { pk: string; sk: string }) => dueDraft(storage, readers, key, now);

  async function sweep(stop: () => boolean = () => false) {
    const report = { drafted: 0, held: 0, stale: 0, failed: 0, stopped: false };
    const start = now();
    const day = todayInRome(start);
    // Rotate the starting shard so an interrupted run does not starve other companies.
    const first = Math.floor(start.getTime() / (15 * 60_000)) % WORK_SHARDS;
    for (let offset = 0; offset < WORK_SHARDS; offset++) {
      const shard = (first + offset) % WORK_SHARDS;
      let after: StartKey | undefined;
      do {
        if (stop()) return { ...report, stopped: true };
        const page = await duePage(kv, shard, day, after);
        for (let i = 0; i < page.items.length; i += 4) {
          if (stop()) return { ...report, stopped: true };
          const batch = await Promise.allSettled(page.items.slice(i, i + 4).map(process));
          for (const result of batch) {
            if (result.status === 'fulfilled') report[result.value]++;
            else report.failed++;
          }
        }
        after = page.next;
      } while (after);
    }
    return report;
  }
  return { sweep, process };
};

export async function handler(event: unknown, context: { getRemainingTimeInMillis(): number }) {
  if (!process.env.TABLE_NAME || process.env.RECURRING_DRAFTS_ENABLED !== 'true' ||
      !event || typeof event !== 'object' || Object.keys(event).length !== 1 || !('scheduled' in event) ||
      typeof event.scheduled !== 'string' || !/Z$/.test(event.scheduled) || !Number.isFinite(Date.parse(event.scheduled))) {
    throw new Error('Recurring draft worker is disabled or missing a scheduled tick');
  }
  // The actual Rome day controls eligibility. A delayed or retried tick cannot backdate a draft.
  const runner = recurringRunner(kvFromEnv(), () => new Date());
  const report = await runner.sweep(() => context.getRemainingTimeInMillis() < 12_000);
  console.info(JSON.stringify({ msg: 'recurring.tick', ...report }));
  if (report.failed) throw new Error('Recurring draft work failed');
  return report;
}
