/**
 * The stream router's event-source-mapping filter (plan §4.4, ADR-0028), in Lambda's EventBridge pattern syntax.
 * Plain data with no imports: the App stack (infra/src/events.ts) and the filter tests read the same object.
 *
 * Lambda evaluates it before invoking the router, so only `INSERT` records of outbox items reach it: never a TTL or
 * other `REMOVE`, never a `MODIFY` (the router's own dispatch marks included, so no record invokes it twice), and
 * never another item's new image (customer data). Fields are ANDed and the values of one field ORed, and one field
 * takes one matcher, so the mode-partition `pk` (`CMP#<cmp>#test|live`) is checked on two paths of the same value:
 * the key's prefix, the image's suffix. The router checks every record again (repo/outbox.ts).
 */
export const OUTBOX_SORT_KEY_PREFIXES = ['EVT#', 'JOB#', 'DLV#', 'AUD#'] as const;

export const STREAM_ROUTER_FILTER = Object.freeze({
  eventName: ['INSERT'],
  dynamodb: {
    Keys: {
      pk: { S: [{ prefix: 'CMP#' }] },
      sk: { S: OUTBOX_SORT_KEY_PREFIXES.map(prefix => ({ prefix })) },
    },
    NewImage: { pk: { S: [{ suffix: '#test' }, { suffix: '#live' }] } },
  },
});
