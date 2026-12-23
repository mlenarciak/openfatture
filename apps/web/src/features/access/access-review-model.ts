import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { canonical, checksum } from '@/lib/checksum';
import { LocalizedError } from '@/i18n';
import { privileged, type Me, type Membership } from './rights';

export type Report = components['schemas']['AccessReport'];
type Actor = Report['webhooks'][number]['owner'];
export const invalid = () => new LocalizedError('accessReview.changed');
const sameCompany = (a: Membership, b: Membership) => a.id === b.id && a.account === b.account &&
  a.role === b.role && a.sandbox_only === b.sandbox_only && privileged(a.role);

export async function inspect(report: Report, company: Membership, me: Me) {
  const { sha256, ...snapshot } = report;
  const reviewer = me.user?.subject;
  const account = me.memberships?.accounts.find(row => row.id === company.account);
  const own = report.people.find(row => row.subject === reviewer);
  const modes = report.coverage.modes.join(',');
  if (me.credential.type !== 'session' || !reviewer || !me.memberships?.companies.some(item => sameCompany(item, company)) ||
    report.object !== 'access_report' || report.company !== company.id || report.account !== company.account ||
    report.reviewed_by !== reviewer || !own || own.account_role !== (account?.role ?? null) ||
    (!account && (own.company_status !== 'active' || own.company_role !== company.role)) ||
    report.coverage.account_keys !== (account ? 'included' : 'not_authorized') ||
    modes !== (company.sandbox_only ? 'test' : 'test,live') ||
    report.keys.some(key => (!account && key.owner === 'account') || (key.mode && !report.coverage.modes.includes(key.mode))) ||
    [...report.installations, ...report.webhooks].some(row => !report.coverage.modes.includes(row.mode)) ||
    !Number.isFinite(Date.parse(report.as_of)) || sha256 !== await checksum(snapshot)) throw invalid();
}

/** A human can create a management key or an app. Its descendants are separate company credentials.
 * Keep users and key IDs disjoint even if their literal strings happen to match. */
export function subjects(report: Report) {
  const people = new Set(report.people.map(row => row.subject));
  const add = (actor: Actor) => { if (actor.type === 'user') people.add(actor.id); };
  for (const app of report.installations) people.add(app.created_by);
  for (const key of report.keys) add(key.created_by);
  for (const row of report.invitations) add(row.grantor);
  for (const hook of report.webhooks) add(hook.owner);
  return [...people].sort();
}

export function linked(report: Report, subject: string) {
  if (!subject) return report;
  const people = report.people.filter(person => person.subject === subject);
  const installations = report.installations.filter(app => app.created_by === subject);
  const apps = new Set(installations.map(app => app.id));
  const parents = new Set(report.keys.filter(key => key.kind === 'management' && key.created_by.type === 'user' &&
    key.created_by.id === subject).map(key => key.id));
  const keys = report.keys.filter(key => (key.created_by.type === 'user' && key.created_by.id === subject) ||
    (key.parent_key && parents.has(key.parent_key)) || (key.installation && apps.has(key.installation)));
  const ids = new Set(keys.map(key => key.id));
  const matches = (actor: Actor) => actor.type === 'api_key' ? ids.has(actor.id) : actor.id === subject;
  return { people, installations, keys,
    invitations: report.invitations.filter(row => matches(row.grantor)),
    webhooks: report.webhooks.filter(row => matches(row.owner) || (row.installation && apps.has(row.installation))) };
}

export function changed(a: Report, b: Report) {
  const content = (report: Report) => canonical({ ...report, as_of: '', sha256: '' });
  return content(a) !== content(b);
}

/** Keep names in this component only. Check the directory against the versioned report before decorating
 * subject IDs with email addresses. Never merge those labels into the downloaded object. */
export async function readReview(company: Membership, subject: string, signal: AbortSignal) {
  const api = boundV1();
  const path = { company: company.id };
  const labels = new Map<string, { email: string; version: number }>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await unwrap(api.GET('/v1/companies/{company}/members', { params: { path, query: { cursor, limit: 100 } }, signal }));
    for (const member of page.data) if (member.email) labels.set(member.subject, { email: member.email, version: member.version });
    if (!page.has_more) break;
    if (!page.next_cursor || seen.has(page.next_cursor) || seen.size >= 49) throw invalid();
    cursor = page.next_cursor;
    seen.add(cursor);
  } while (cursor);
  const report = await unwrap(api.GET('/v1/companies/{company}/access_report', { params: { path }, signal }));
  const me = await unwrap(api.GET('/v1/me', { signal }));
  if (!subject || me.user?.subject !== subject) throw invalid();
  await inspect(report, company, me);
  const names = new Map<string, string>();
  for (const person of report.people) {
    const label = labels.get(person.subject);
    if (label && label.version === person.version) names.set(person.subject, label.email);
  }
  return { report, names };
}
