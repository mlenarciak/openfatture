// An offline exercise with unsigned synthetic JSON. Never expose it as an HTTP endpoint.
// For real requests verify the Standard Webhooks signature first and use a durable transactional inbox.
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

function ensure(condition) {
  if (!condition) throw Error();
}
function replay(example) {
  const { company, invoice, arrivals, events } = example;
  const byId = new Map(events.map(event => [event.id, event]));
  ensure(byId.size === events.length);
  const inbox = new Map();
  let current;
  let duplicates = 0;
  let olderReads = 0;
  let reads = 0;
  for (const { event: id, source, read } of arrivals) {
    const event = byId.get(id);
    ensure(source === 'webhook' || source === 'poll');
    ensure(event.object === 'event' && event.api_version === '2026-12-01' && event.company === company &&
      event.livemode === false && event.data.id === invoice && /^evt_[0-9A-HJKMNP-TV-Z]{26}$/.test(id));

    // One scoped inbox covers both callbacks and the pull feed. Persist before acknowledging a real request.
    const key = [company, 'test', id].join('/');
    if (inbox.has(key)) {
      duplicates++;
      continue;
    }
    inbox.set(key, { event, processed: false });

    // An asynchronous worker reads GET /v1/invoices/{id} with the pinned company and mode.
    // The local example replays a projection of that read, including one deliberately delayed reply.
    reads++;
    ensure(read.object === 'invoice' && read.id === invoice && read.livemode === false && Number.isSafeInteger(read.version) &&
      read.version > 0 && (event.data.version === null || read.version >= event.data.version));
    // In a database, check the current version and mark the inbox item processed in one transaction.
    // Retry a failed read. Never choose a fiscal state from callback order, timestamps or a delivery ID.
    if (!current || read.version > current.version) current = read;
    else if (read.version < current.version) olderReads++;
    else ensure(isDeepStrictEqual(read, current));
    inbox.get(key).processed = true;
  }
  ensure([...inbox.values()].every(row => row.processed));
  ensure(inbox.size === byId.size && isDeepStrictEqual({ invoice: current, stored: inbox.size, duplicates }, example.expected));
  return { name: example.name, status: current.status, fiscal_issuance: current.fiscal_issuance,
    attempt: current.sdi.best_attempt, reads, duplicates, older_reads_ignored: olderReads };
}

try {
  const fixtures = JSON.parse(await readFile(new URL('./event-recovery.json', import.meta.url), 'utf8'));
  ensure(fixtures.object === 'event_recovery_examples.v1' && fixtures.cases.length === 5);
  const result = fixtures.cases.map(replay);
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error('Recovery example failed. Check the original synthetic fixture and the expected invoice reads.');
  process.exitCode = 1;
}
