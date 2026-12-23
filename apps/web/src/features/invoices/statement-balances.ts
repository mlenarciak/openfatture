import { canonical, checksum } from '@/lib/checksum';
import { changed, paging, type Movement } from './statement-model';
import { decimal, inspectEntry, units, type Adjustment, type Candidate, type Entry } from './statement-matching';

type Page = { data: Entry[]; has_more: boolean; next_cursor: string | null };
type Pending = { payment: string; document: string; amount: string };
export type Checkpoint = {
  cursor: string;
  version: number;
  digest: string;
  review: string;
  matched: string;
  excluded: boolean;
  releases: Record<string, Pending>;
};
export const linkKey = (row: Entry, version = row.version) => row.movement + '/' + version;

const stateAt = (matched: bigint, full: bigint, excluded: boolean) =>
  excluded ? 'excluded' : !matched ? 'unmatched' : matched === full ? 'matched' : 'partial';

/** Walk from the saved head towards zero. Each page must continue the exact previous digest, balance and release list. */
export async function inspectJournal(head: Movement | Candidate, page: Page, from?: Checkpoint): Promise<Checkpoint | undefined> {
  const cash = 'payment' in head;
  const source = cash ? head.payment : head;
  const scope = { company: source.company, live: source.livemode };
  const full = units(source.amount);
  const releases = { ...from?.releases };
  let version = from?.version ?? head.version;
  let digest = from?.digest ?? head.previous_sha256;
  let review = from?.review ?? head.review_sha256;
  let matched = units(from?.matched ?? head.matched);
  let excluded = from?.excluded ?? (!cash && head.state === 'excluded');
  paging(page, from?.cursor);
  if (!page.data.length && version) throw changed();
  for (const row of page.data) {
    await inspectEntry(row, scope);
    const r = row.request;
    if (row.record_sha256 !== digest || version < 1 ||
        (cash ? row.payment_version !== version || row.document !== head.payment.document ||
          r.payment !== head.payment.id || row.payment_matched_after !== decimal(matched)
          : row.movement !== head.id || row.version !== version || row.matched_after !== decimal(matched) ||
            excluded !== (r.action === 'exclude'))) throw changed();
    if (r.action === 'release') {
      const key = linkKey(row, r.releases);
      if (releases[key]) throw changed();
      releases[key] = { payment: r.payment!, document: row.document!, amount: row.amount! };
      matched += units(row.amount!);
    } else if (r.action === 'allocate') {
      const key = linkKey(row);
      const later = releases[key];
      if (later && (later.payment !== r.payment || later.document !== row.document || later.amount !== row.amount)) throw changed();
      delete releases[key];
      matched -= units(row.amount!);
    } else if (cash || releases[linkKey(row)]) throw changed();
    if (matched < 0n || matched > full) throw changed();
    version--;
    digest = cash ? row.payment_previous_sha256 : row.previous_sha256;
    excluded = r.action === 'reopen';
    if (!cash) {
      // A movement's identity and imported facts never change. Restore the exact header seen by each reviewer.
      const { review_sha256: _, ...current } = head;
      review = await checksum({ ...current, version, previous_sha256: digest, state: stateAt(matched, full, excluded),
        matched: decimal(matched), remaining: decimal(full - matched) });
      if (review !== r.review_sha256) throw changed();
    }
  }
  if (page.has_more !== (version > 0) || !!digest !== !!version) throw changed();
  if (digest && page.next_cursor) return { cursor: page.next_cursor, version, digest, review, matched: decimal(matched), excluded, releases };
  if (matched || excluded || Object.keys(releases).length) throw changed();
  return undefined;
}

export async function inspectSaved(row: Entry, head: Movement, who: string, input: Adjustment, payment?: Candidate, release?: Entry) {
  await inspectEntry(row, { company: head.company, live: head.livemode });
  const delta = input.action === 'allocate' ? units(input.amount!) : input.action === 'release' ? -units(release!.amount!) : 0n;
  const matched = units(head.matched) + delta;
  if (row.actor.type !== 'user' || row.actor.id !== who || row.movement !== head.id || row.previous_sha256 !== head.previous_sha256 ||
      canonical(row.request) !== canonical(input) || row.matched_after !== decimal(matched) || matched < 0n || matched > units(head.amount) ||
      (!!payment !== !!input.payment) || (release && (input.releases !== release.version || release.amount !== row.amount))) throw changed();
  if (payment && (row.payment_version !== payment.version + 1 || row.payment_previous_sha256 !== payment.previous_sha256 ||
      row.document !== payment.payment.document || row.payment_matched_after !== decimal(units(payment.matched) + delta))) throw changed();
}
