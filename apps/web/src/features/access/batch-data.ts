import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { authorized, rowsFor, type Directory, type Item, type Plan } from './batch-model';

export class SelectionChanged extends Error {}
async function current(plan: Plan) {
  const me = await unwrap(boundV1().GET('/v1/me'));
  if (!authorized(me, plan) || (plan.grant.access_expires_at && !(Date.parse(plan.grant.access_expires_at) > Date.now()))) {
    throw new SelectionChanged();
  }
}

/** Limit inspection to the requested emails. Keep the rest of each directory out of component state. */
async function directory(company: string, addresses: string[]): Promise<Directory> {
  const selected = new Set(addresses);
  const api = boundV1();
  const result = { members: new Set<string>(), invitations: new Set<string>() };
  for (const kind of ['members', 'invitations'] as const) {
    const seen = new Set<string>();
    let cursor: string | undefined;
    while (true) {
      const params = { path: { company }, query: { cursor, limit: 100 } };
      const page = kind === 'members' ? await unwrap(api.GET('/v1/companies/{company}/members', { params }))
        : await unwrap(api.GET('/v1/companies/{company}/invitations', { params }));
      for (const item of page.data) {
        if ('company' in item && item.company !== company) throw new SelectionChanged();
        const address = item.email?.toLowerCase();
        if (address && selected.has(address)) result[kind].add(address);
      }
      if (!page.has_more) break;
      if (!page.next_cursor || seen.has(page.next_cursor) || seen.size >= 99) throw new SelectionChanged();
      cursor = page.next_cursor;
      seen.add(cursor);
    }
  }
  return result;
}

export async function inspect(plan: Plan, signal: AbortSignal) {
  await current(plan);
  const known = new Map<string, Directory>();
  for (const company of plan.selected) {
    signal.throwIfAborted();
    known.set(company.id, await directory(company.id, plan.addresses));
  }
  signal.throwIfAborted();
  return rowsFor(plan, known);
}

const uncertain = (item: Item): Item => ({ ...item, status: 'uncertain' });
async function invite(plan: Plan, item: Item): Promise<Item> {
  const { company, email } = item;
  try {
    const { delivery, invitation } = await unwrap(boundV1().POST('/v1/companies/{company}/invitations', {
      params: { path: { company } }, body: { ...plan.grant, email, send_email: plan.mail, locale: plan.locale },
    }));
    if (!['in_app', 'submitted', 'unavailable'].includes(delivery) || !invitation.id || invitation.company !== company || invitation.email !== email || invitation.role !== plan.grant.role ||
      invitation.access_expires_at !== plan.grant.access_expires_at ||
      JSON.stringify(invitation.scopes) !== JSON.stringify(plan.grant.scopes)) return uncertain(item);
    return { ...item, status: delivery, id: invitation.id };
  } catch (error) {
    if (!(error instanceof V1ProblemError) || !error.status || error.status === 408 || error.status >= 500) return uncertain(item);
    if (error.code === 'invitation_pending') return { ...item, status: 'pending' };
    if (error.status === 429) return { ...item, status: 'rate_limited' };
    if ([401, 403, 404].includes(error.status)) return { ...item, status: 'denied' };
    return { ...item, status: 'failed' };
  }
}

/** One request at a time. Never expand a frozen review, replay an unknown outcome or post after unmount. */
export async function runBatch(plan: Plan, reviewed: Item[], signal: AbortSignal, progress: (items: Item[]) => void) {
  const results = [...reviewed];
  const finished = (reason: 'changed' | 'stopped' | 'failed'): Item[] =>
    results.map(item => item.status === 'ready' ? { ...item, status: reason } : item);
  try {
    const fresh = await inspect(plan, signal);
    const limited = new Set<string>();
    for (const [index, item] of reviewed.entries()) {
      if (item.status !== 'ready') continue;
      if (signal.aborted) return finished('stopped');
      const now = fresh[index];
      if (!now || now.company !== item.company || now.email !== item.email) return finished('changed');
      if (now.status !== 'ready') results[index] = now;
      else if (limited.has(item.company)) results[index] = { ...item, status: 'rate_limited' };
      else {
        await current(plan);
        if (signal.aborted) return finished('stopped');
        const result = await invite(plan, item);
        results[index] = result;
        if (result.status === 'rate_limited') limited.add(item.company);
        if (result.status === 'uncertain' || result.status === 'denied') return finished('stopped');
      }
      progress([...results]);
    }
    return results;
  } catch (error) {
    return finished(signal.aborted ? 'stopped' : error instanceof SelectionChanged ? 'changed' : 'failed');
  }
}
