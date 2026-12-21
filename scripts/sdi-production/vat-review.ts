/** Documents are hostile input. Fetch only during an attended review, never open them here.
 * No document content, legal identifiers or user responses are written to the terminal or persistent review record. */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { KeyValueStore } from '@openfatture/storage';
import { z } from 'zod';
import {
  eligibleOwner, expireReview, queuedReviews, readReview, reviewDecision, reviewExpiry, reviewState, tenantScope,
  type CurrentReview, type Repository, type ReviewTarget,
} from '../../apps/api/src/repo/index.js';
import { evidenceKey, fileSchema, verificationId, type ReviewFiles, type ReviewFile } from '../../apps/api/src/review-files.js';
import { ensure, privateText } from './identity.js';
import { personalReference, privatePath } from './personal.js';

const caseSchema = personalReference.extend({
  object: z.literal('vat_review_case.v1'), id: verificationId, companyVersion: z.int().positive(),
  revision: z.int().positive(), expiresAt: z.iso.datetime(),
});
type Case = z.infer<typeof caseSchema>;
type Target = ReviewTarget & { current: CurrentReview };
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const write = (file: string, data: string | Uint8Array) => writeFileSync(privatePath(file), data, { mode: 0o600, flag: 'wx' });
const json = (object: unknown) => JSON.stringify(object, null, 2) + '\n';
const reference = ({ scope, company, profile, current }: Target): Case => ({
  object: 'vat_review_case.v1', id: current.record.id, account: scope.account, company: scope.company,
  profileVersion: profile.version, companyVersion: company.version, revision: current.revision,
  expiresAt: new Date(reviewExpiry(current.record)).toISOString(),
});

async function ready(repo: Repository, target: Target, now: Date) {
  const { current: { record }, scope, company, profile } = target;
  if (target.current.record.proof === 'identity' || reviewState(target, now) !== 'pending' || company.vat_verification.state !== 'pending' || !eligibleOwner(scope, company, profile)) return false;
  const owner = await repo.companyMember(scope, record.owner);
  return owner?.role === 'owner' && owner.created === record.owner_since && (owner.version ?? 0) === record.owner_version;
}

/** Private reference files carry only opaque identifiers and versions. Re-read everything before inspection. */
export async function listCases(kv: KeyValueStore, repo: Repository, directory: string, now: Date) {
  privatePath(join(directory, 'review.json'));
  let count = 0;
  for await (const target of queuedReviews(kv, repo)) {
    if (!await ready(repo, target, now)) continue;
    const value = reference(target);
    write(join(directory, value.id + '.json'), json(value));
    count++;
  }
  return count;
}
export async function loadCase(repo: Repository, file: string, now: Date): Promise<Target> {
  return currentCase(repo, caseSchema.parse(JSON.parse(privateText(privatePath(file)))), now);
}

async function currentCase(repo: Repository, ref: Case, now: Date): Promise<Target> {
  const scope = tenantScope({ account: ref.account, company: ref.company, mode: 'live' });
  const [company, profile, current] = await Promise.all([repo.company(scope), repo.profile(scope), readReview(repo, scope)]);
  ensure(company && profile && current, 'No review for this case');
  const target = { scope, company, profile, current };
  const expected = reference(target);
  ensure((Object.keys(expected) as (keyof Case)[]).every(k => ref[k] === expected[k]) && await ready(repo, target, now),
    'Review expired, withdrawn or changed. List current cases again');
  return target;
}

const types = {
  'image/jpeg': ['jpg', 'ffd8ff'], 'image/png': ['png', '89504e470d0a1a0a'], 'application/pdf': ['pdf', '255044462d'],
} as const;
export type ReadFile = (id: string, descriptor: ReviewFile, signal?: AbortSignal) => Promise<Uint8Array>;
export function download(client: S3Client, bucket: string, account: string): ReadFile {
  return async (id, descriptor, signal) => {
    const timeout = AbortSignal.timeout(30_000);
    const file = fileSchema.parse(descriptor);
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, ExpectedBucketOwner: account,
      Key: evidenceKey(id, file.slot), ChecksumMode: 'ENABLED' }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const body = response.Body;
    if (!body || response.ContentLength !== file.bytes || response.ContentType !== file.content_type ||
        response.ServerSideEncryption !== 'AES256' || response.ChecksumSHA256 !== Buffer.from(file.sha256, 'hex').toString('base64')) {
      if (body && 'destroy' in body) body.destroy();
      throw new Error('Review file unavailable');
    }
    return body.transformToByteArray();
  };
}

/** A short-lived, operator-only tmpfs directory. Never use a persistent directory as a fallback. */
export async function withPreview<T>(target: Target, read: ReadFile, inspect: (path: string) => Promise<T>) {
  ensure(statfsSync('/dev/shm').type === 0x01021994, 'An operator workstation with a private tmpfs is required');
  const directory = mkdtempSync('/dev/shm/openfatture-review-');
  const created: string[] = [];
  const save = (name: string, bytes: Uint8Array | string) => {
    const path = join(directory, name);
    created.push(path);
    write(path, bytes);
  };
  const dispose = () => {
    for (const file of created) {
      try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    rmdirSync(directory);
  };
  const exit = () => process.exit(1);
  process.once('exit', dispose);
  process.once('SIGINT', exit);
  process.once('SIGTERM', exit);
  process.once('SIGHUP', exit);
  try {
    const { record } = target.current;
    for (const descriptor of record.files) {
      const file = fileSchema.parse(descriptor);
      const bytes = await read(record.id, file);
      try {
        const [extension, magic] = types[file.content_type];
        ensure(bytes.byteLength === file.bytes && digest(bytes) === file.sha256 &&
          Buffer.from(bytes.subarray(0, magic.length / 2)).toString('hex') === magic, 'Evidence check failed. Do not approve');
        save(file.slot + '.' + extension, bytes);
      } finally { bytes.fill(0); }
    }
    const { name, vat_number, tax_code } = target.profile.profile.identity;
    save('profile.json', json({ name, vat_number, tax_code, proof: record.proof }));
    return await inspect(directory);
  } finally {
    process.off('exit', dispose);
    process.off('SIGINT', exit);
    process.off('SIGTERM', exit);
    process.off('SIGHUP', exit);
    dispose();
  }
}

export type Ask = (prompt: string, signal: AbortSignal) => Promise<string>;
export const askReviewer: Ask = async (prompt, signal) => {
  ensure(process.stdin.isTTY && process.stdout.isTTY, 'Use an attended private terminal');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(prompt, { signal })).trim(); }
  finally { rl.close(); }
};

async function attest(target: Target, read: ReadFile, ask: Ask, signal: AbortSignal) {
  const question = async (prompt: string) => {
    signal.throwIfAborted();
    return ask(prompt + ' > ', signal);
  };
  const decision = await question('Type inspect to review privately, reject for an unusable submission, or Enter to cancel');
  ensure(decision === 'inspect' || decision === 'reject', 'Review cancelled');
  if (decision === 'reject') return { verdict: 'rejected' as const };
  return withPreview(target, read, async directory => {
    const id = await question('Use an isolated offline viewer for ' + directory + '. Check both sides of a valid photo ID against the live holder and tax code. Type match, reject, or Enter to cancel');
    if (id === 'reject') return { verdict: 'rejected' as const };
    ensure(id === 'match', 'Review cancelled');
    const manual = target.current.record.proof === 'manual';
    const vat = await question(manual
      ? 'Independently verify VAT ownership using an authoritative source. Type its opaque internal reference (ref_…), reject, or Enter to cancel'
      : 'Check the allocation certificate against the holder, tax code and VAT number. Type match, reject, or Enter to cancel');
    if (vat === 'reject') return { verdict: 'rejected' as const };
    ensure(manual ? /^ref_[A-Za-z0-9_-]{8,64}$/.test(vat) : vat === 'match', 'Review cancelled');
    return { verdict: 'verified' as const, identityMatched: true, vatOwnershipMatched: true,
      ...(manual ? { independentRecordSha256: digest(vat) } : {}) };
  });
}

async function erase(inbox: ReviewFiles, { record }: CurrentReview) {
  try { await inbox.erase(record.id, record.files); return true; }
  catch { return false; } // The private inbox lifecycle is the fallback. Never retry a committed decision.
}

/** An unsigned case reference is a locator only. A written proposal is not evidence that the transaction committed. */
export async function decideCase(repo: Repository, inbox: ReviewFiles, input: {
  file: string; out: string; operatorArn: string; read: ReadFile; ask: Ask; now: () => Date;
}) {
  privatePath(input.out);
  ensure(/^arn:aws:(?:iam|sts)::\d{12}:(?:user|assumed-role)\/.+$/.test(input.operatorArn), 'Use a named reviewer identity');
  const target = await loadCase(repo, input.file, input.now());
  const { current: { record } } = target;
  const lifetime = reviewExpiry(record) - input.now().getTime();
  ensure(lifetime > 0, 'Review expired');
  const cancel = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(Math.min(lifetime, 15 * 60_000)), cancel.signal]);
  const check = async () => {
    signal.throwIfAborted();
    await currentCase(repo, reference(target), input.now());
    signal.throwIfAborted();
  };
  // An owner can withdraw while the reviewer is reading the prompt. Validate every download,
  // then again before disclosing a preview. Close an idle preview when authority changes.
  const read: ReadFile = async (id, file) => {
    await check();
    const bytes = await input.read(id, file, signal);
    try { await check(); return bytes; }
    catch (error) { bytes.fill(0); throw error; }
  };
  const watcher = setInterval(() => { void check().catch(() => cancel.abort()); }, 15_000);
  watcher.unref();
  let result: Awaited<ReturnType<typeof attest>>;
  try { result = await attest(target, read, input.ask, signal); }
  finally { clearInterval(watcher); }
  const expected = result.verdict + ' ' + record.id.slice(-6);
  signal.throwIfAborted();
  ensure(await input.ask('Close the viewer. Confirm VAT review only, no SdI mandate. Type "' + expected + '" > ', signal) === expected,
    'Review cancelled');
  await check();
  const at = input.now();
  ensure(reviewState(target, at) === 'pending', 'Review expired');
  const operator = digest(input.operatorArn);
  const proposal = json({ object: 'vat_review_proposal.v1', reference: reference(target), operatorSha256: operator,
    proof: record.proof, privacyVersion: record.privacy_version, reviewedAt: at.toISOString(), ...result });
  write(input.out, proposal);
  await reviewDecision(repo, target, { id: record.id, verdict: result.verdict, operator, evidenceSha256: digest(proposal) }, at);
  return { verdict: result.verdict, erased: await erase(inbox, target.current) };
}

export async function expireCases(kv: KeyValueStore, repo: Repository, inbox: ReviewFiles, now: Date) {
  let expired = 0, deferred = 0;
  for await (const target of queuedReviews(kv, repo, now)) {
    await expireReview(repo, target, now);
    expired++;
    if (!await erase(inbox, target.current)) deferred++;
  }
  return { expired, deferred };
}
