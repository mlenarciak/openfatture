import { todayInRome } from '@openfatture/domain/civil-date';
import { boundV1, unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';

type Summary = components['schemas']['UsageSummary'];
type Page = components['schemas']['UsageList'];
type Row = Page['data'][number];
export type Filter = Pick<Summary, 'company' | 'livemode' | 'period' | 'installation'>;
const issue = () => new LocalizedError('meter.changed');
const empty = () => ({ records: 0, units: 0, direct: 0, via_installation: 0, outbound_queued: 0, inbound_received: 0 });
const mode = (filter: Filter) => filter.livemode ? 'live' : 'test';
const id = /^[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}$/;

export async function reviewer(filter: Filter, signal: AbortSignal) {
  const me = await unwrap(boundV1().GET('/v1/me', { signal }));
  const grant = me.memberships?.companies.find(row => row.id === filter.company);
  if (!grant || (filter.livemode && grant.sandbox_only !== false) || !['owner', 'admin', 'accountant'].includes(grant.role) ||
      me.credential.type !== 'session' || !me.user?.subject) throw issue();
  return canonical({ subject: me.user.subject, grant });
}

export async function reconcile(filter: Filter, summary: Summary, fetch: (cursor?: string) => Promise<Page>,
  progress: (read: number, records: number) => void) {
  if (summary.object !== 'usage_summary' || summary.company !== filter.company || summary.period !== filter.period ||
      summary.livemode !== filter.livemode || summary.installation !== filter.installation || summary.chargeable !== false ||
      !Number.isFinite(Date.parse(summary.observed_at)) || !Number.isSafeInteger(summary.totals?.records) ||
      summary.totals.records < 0 || summary.totals.records > 15_000 || !/^[a-f0-9]{64}$/.test(summary.records_sha256)) throw issue();
  const records: Row[] = [];
  const totals = empty();
  const days = new Map<string, Summary['totals']>();
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined, previous = '';
  do {
    const page = await fetch(cursor);
    if (page.object !== 'list' || !Array.isArray(page.data) || page.data.length > 100 ||
        page.page_units !== (filter.livemode ? page.data.length : 0)) throw issue();
    for (const row of page.data) {
      const order = row.created + '#' + row.resource;
      if (row.object !== 'usage_record' || row.period !== filter.period || row.company !== filter.company ||
          row.livemode !== filter.livemode || row.chargeable !== false || row.units !== (filter.livemode ? 1 : 0) ||
          (filter.installation && row.installation !== filter.installation) || (row.key !== null && !id.test(row.key)) ||
          (row.installation !== null && (!row.key || !id.test(row.installation) || !row.installation.startsWith('ins_'))) ||
          !id.test(row.resource) || !(row.kind === 'inbound_received' ? row.resource.startsWith('rin_') :
            row.kind === 'outbound_queued' && row.resource.startsWith('inv_')) || seen.has(row.resource) ||
          order <= previous || !Number.isFinite(Date.parse(row.created)) || records.length >= summary.totals.records) throw issue();
      const date = todayInRome(new Date(row.created));
      if (date.slice(0, 7) !== filter.period) throw issue();
      previous = order;
      seen.add(row.resource);
      const daily = days.get(date) ?? empty();
      for (const counts of [totals, daily]) {
        counts.records++;
        counts.units += row.units;
        counts[row.installation ? 'via_installation' : 'direct']++;
        counts[row.kind]++;
      }
      days.set(date, daily);
      records.push(row);
    }
    progress(records.length, summary.totals.records);
    if (page.has_more === false && page.next_cursor === null) break;
    if (page.has_more !== true || typeof page.next_cursor !== 'string' || !page.next_cursor || cursors.has(page.next_cursor) ||
        cursors.size >= 300) throw issue();
    cursors.add(page.next_cursor);
    cursor = page.next_cursor;
  } while (cursor);
  const daily = [...days].map(([date, counts]) => ({ date, ...counts }));
  if (canonical(totals) !== canonical(summary.totals) || canonical(daily) !== canonical(summary.days) ||
      await checksum({ ...filter, records }) !== summary.records_sha256) throw issue();
  return { object: 'usage_reconciliation.v1' as const, summary, records };
}

export async function review(filter: Filter, signal: AbortSignal, progress: (read: number, records: number) => void) {
  const actor = await reviewer(filter, signal);
  const query = { period: filter.period, installation: filter.installation ?? undefined };
  const api = boundV1(filter.company, mode(filter));
  const summary = await unwrap(api.GET('/v1/usage/summary', { params: { query }, signal }));
  const report = await reconcile(filter, summary, cursor => unwrap(api.GET('/v1/usage',
    { params: { query: { ...query, limit: 100, cursor } }, signal })), progress);
  if (actor !== await reviewer(filter, signal)) throw issue();
  return { actor, report };
}
