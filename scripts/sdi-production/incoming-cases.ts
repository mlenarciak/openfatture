/** Manual follow-up of gateway arrivals. This operator-only register has no delivery, fiscal or tenant writes.
 * A customer obtaining a document from another channel never counts as a receipt in our ledger. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { when, type Item, type KeyValueStore, type StartKey } from '@openfatture/storage';
import { keys } from '../../apps/api/src/repo/index.js';
import { ensure } from './identity.js';
import { incomingInbox, incomingStatus } from './incoming.js';

type Params = Parameters<typeof incomingInbox>;
type Profile = Params[0];
type Target = Params[1];
type Store = Pick<KeyValueStore, 'get' | 'query' | 'transact'>;
type Ports = Omit<Params[3], 'kv'> & { kv: Store };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.iso.datetime({ precision: 3 });
const receipt = z.strictObject({ day: z.iso.date(), arrivalSha256: hex });
const common = receipt.extend({ version: z.int().min(0).max(999999999998), observed: incomingStatus, evidenceSha256: hex });
export const caseReview = z.discriminatedUnion('action', [
  common.extend({ action: z.enum(['claim', 'escalate', 'reopen']), followUpAt: instant }),
  common.extend({ action: z.literal('confirm_recorded') }),
  common.extend({ action: z.literal('confirm_external'), independentAccessConfirmed: z.literal(true) }),
]);
const record = z.strictObject({
  review: caseReview, operatorSha256: hex, prior: hex.nullable(), approval: hex, at: instant,
});
type Entry = z.infer<typeof record>;
type Review = z.infer<typeof caseReview>;
const open = (entry: Entry) => 'followUpAt' in entry.review;
const version = (entry?: Entry) => entry ? entry.review.version + 1 : 0;
const fingerprint = (entry: Entry) => sha(JSON.stringify(record.parse(entry)));
const channelId = ({ account, region, context }: Profile) => {
  const name = context.sdiProviderContext;
  ensure(typeof name === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(name), 'Invalid incoming channel');
  return sha(JSON.stringify(['prod', account, region, name, 'RicezioneFatture']));
};
function parseRow(item: Item, channel: string, kind: 'current' | 'open' | 'log') {
  const entry = record.parse(item.entry);
  const { day, arrivalSha256 } = entry.review;
  const key = kind === 'current' ? keys.incomingCase(channel, day, arrivalSha256) :
    kind === 'open' ? keys.incomingCaseOpen(channel, day, arrivalSha256) : keys.incomingCaseEntry(channel, day, arrivalSha256, version(entry));
  ensure(key.pk === item.pk && key.sk === item.sk && item.fingerprint === fingerprint(entry) &&
    (kind !== 'open' || open(entry)), 'Invalid follow-up record');
  return entry;
}

async function entries(kv: Store, channel: string, prefix: string, kind: Parameters<typeof parseRow>[2]) {
  const rows: Entry[] = [];
  let after: StartKey | undefined;
  do {
    const page = await kv.query({ pk: keys.incomingCases(channel), sk: { prefix }, ...(after ? { after } : {}) });
    for (const item of page.items) rows.push(parseRow(item, channel, kind));
    after = page.next;
  } while (after);
  return rows;
}

function summary(entry: Entry, now: Date) {
  const { review, operatorSha256, at } = entry;
  const followUpAt = 'followUpAt' in review ? review.followUpAt : null;
  return { day: review.day, arrivalSha256: review.arrivalSha256, observed: review.observed, operatorSha256, at,
    version: version(entry), action: review.action, followUpAt, overdue: !!followUpAt && followUpAt <= now.toISOString() };
}

/** Strongly consistent base-table query of assigned work, across days. Only daily reconciliation discovers new arrivals. */
export async function incomingBacklog(profile: Profile, kv: Store, now = new Date()) {
  const cases = await entries(kv, channelId(profile), keys.incomingCaseBacklog, 'open');
  const rows = cases.map(entry => summary(entry, now)).sort((a, b) => a.followUpAt!.localeCompare(b.followUpAt!));
  return { assigned: rows.length, overdue: rows.filter(row => row.overdue).length, rows };
}

/** Preserve the raw diagnosis. A closed fallback, a changed finding and a recorded arrival are distinguishable. */
export async function incomingCases(profile: Profile, target: Target, day: string, ports: Ports, now = new Date()) {
  const inventory = await incomingInbox(profile, target, day, ports, now);
  const cases = await entries(ports.kv, channelId(profile), keys.incomingCaseFilter(day), 'current');
  const previous = new Map(cases.map(entry => [entry.review.arrivalSha256, entry]));
  const rows = inventory.rows.map(row => {
    const entry = previous.get(row.arrivalSha256);
    previous.delete(row.arrivalSha256);
    return { ...row, unassigned: !entry && row.status !== 'recorded', changed: !!entry && entry.review.observed !== row.status,
      followUp: entry ? summary(entry, now) : null };
  });
  const missing = Array.from(previous.values(), entry => summary(entry, now));
  return { ...inventory, unassigned: rows.filter(row => row.unassigned).length, changed: rows.filter(row => row.changed).length, missing, rows };
}

export async function caseHistory(profile: Profile, kv: Store, day: string, arrivalSha256: string) {
  receipt.parse({ day, arrivalSha256 });
  const channel = channelId(profile);
  const log = await entries(kv, channel, keys.incomingCaseHistory(day, arrivalSha256), 'log');
  const current = await kv.get(keys.incomingCase(channel, day, arrivalSha256));
  ensure(current && log.length > 0 && fingerprint(parseRow(current, channel, 'current')) === fingerprint(log.at(-1)!) &&
    log.every((entry, i) => entry.review.version === i && entry.prior === (i === 0 ? null : fingerprint(log[i - 1]!))),
    'Missing or inconsistent case history. Recheck the selected arrival');
  return { day, arrivalSha256, versions: log.length, log };
}

function nextAction(review: Review, previous: Entry | undefined, operator: string, now: Date) {
  const { observed, action } = review;
  if ('followUpAt' in review) ensure(review.followUpAt > now.toISOString(), 'Choose a future follow-up time');
  if (action === 'reopen') {
    ensure(previous && !open(previous), 'Reopen a closed case only');
    return;
  }
  if (action === 'claim') {
    ensure(previous ? open(previous) : observed !== 'recorded', 'Claim an exception or take over an open case');
    return;
  }
  ensure(previous && open(previous) && previous.operatorSha256 === operator, 'Claim this case before updating it');
  if (action === 'confirm_recorded') ensure(observed === 'recorded', 'No matching recorded receipt');
  if (action === 'confirm_external') ensure(observed === 'unsupported_container' || observed === 'decode_failed',
    'Only an unsupported delivery can be resolved through independent access');
}

/** Preview again under the same operator session. Conditional writes serialize ownership, hash-linked log and
 * the open queue. The original observation may change separately, so a later comparison still surfaces drift. */
export async function reviewIncomingCase(profile: Profile, target: Target, input: Review, operatorArn: string,
  ports: Ports, approval?: string, now = new Date()) {
  const match = /^arn:aws:(?:iam::(\d{12}):user\/[\w+=,.@/-]+|sts::(\d{12}):assumed-role\/[\w+=,.@/-]+\/[\w+=,.@-]+)$/.exec(operatorArn);
  ensure(match && (match[1] ?? match[2]) === profile.account, 'Use a named production operator');
  const review = caseReview.parse(input);
  const { day, arrivalSha256 } = review;
  const { kv } = ports;
  const operatorSha256 = sha(operatorArn);
  const channel = channelId(profile);
  const current = keys.incomingCase(channel, day, arrivalSha256);
  const queue = keys.incomingCaseOpen(channel, day, arrivalSha256);
  const log = keys.incomingCaseEntry(channel, day, arrivalSha256, review.version + 1);
  const row = await kv.get(current);
  const previous = row && parseRow(row, channel, 'current');
  if (approval && version(previous) > review.version) {
    // A response was lost. Report only an exact historical commit, never reapply or infer current resolution.
    const committed = await kv.get(log);
    const entry = committed && parseRow(committed, channel, 'log');
    ensure(entry && entry.operatorSha256 === operatorSha256 && entry.approval === approval &&
      JSON.stringify(entry.review) === JSON.stringify(review), 'The case has changed. Check its history');
    return { status: 'already_applied' as const, appliedVersion: version(entry), currentVersion: version(previous) };
  }
  ensure(version(previous) === review.version, 'The case has changed. Refresh the inventory');
  nextAction(review, previous, operatorSha256, now);
  const inventory = await incomingInbox(profile, target, day, ports, now);
  const finding = inventory.rows.find(item => item.arrivalSha256 === arrivalSha256);
  ensure(finding && finding.status === review.observed, 'No arrival matches this review. Refresh the inventory');
  const prior = previous ? fingerprint(previous) : null;
  const digest = sha(JSON.stringify({ operation: 'incoming_case.v1', channel, bucket: target.bucket, encryption: target.kmsKey,
    recipientCode: profile.context.sdiRecipientCode, review, operatorSha256, prior, finding }));
  if (approval === undefined) return { status: 'ready' as const, digest, operatorSha256, day, arrivalSha256, evidenceSha256: review.evidenceSha256, observed: finding.status,
    action: review.action, nextVersion: review.version + 1, followUpAt: 'followUpAt' in review ? review.followUpAt : null };
  ensure(approval === digest, 'Preview the current case before confirming this action');
  const entry = record.parse({ review, operatorSha256, prior, at: now.toISOString(), approval });
  const data = { entry, fingerprint: fingerprint(entry) };
  const state = prior ? when.eq('fingerprint', prior) : when.itemAbsent;
  const assigned = previous && open(previous) ? state : when.itemAbsent;
  await kv.transact([
    { put: { ...current, ...data }, when: state },
    { put: { ...log, ...data }, when: when.itemAbsent },
    open(entry) ? { put: { ...queue, ...data }, when: assigned } : { delete: queue, when: assigned },
  ]);
  return { status: 'applied' as const, ...summary(entry, now) };
}
