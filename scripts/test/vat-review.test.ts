import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { S3Client } from '@aws-sdk/client-s3';
import { MemoryKV } from '@openfatture/storage';
import { createPresetProfile } from '@openfatture/domain';
import {
  companyItem, keys, membershipItems, ownerDecision, prepareReview, profileItem, readReview, Repository, tenantScope,
} from '../../apps/api/src/repo/index.js';
import { REVIEW_LIFETIME, UPLOAD_LIFETIME, type ReviewFiles, type ReviewFile } from '../../apps/api/src/review-files.js';
import { argumentsFor, bindingReview } from '../sdi-production.js';
import { decideCase, download, expireCases, listCases, loadCase, withPreview, type Ask } from '../sdi-production/vat-review.js';

const date = new Date('2026-12-20T13:05:00Z');
const id = 'vfy_' + 'V'.repeat(26);
const owner = 'test-owner';
const operatorArn = 'arn:aws:sts::111111111111:assumed-role/Review/fixture';
const scope = tenantScope({ account: 'acct_' + 'A'.repeat(26), company: 'cmp_' + 'B'.repeat(26), mode: 'live' });
const vat = '12345678903';
const cf = 'RSSMRA85T10A562S';
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const image = (side: ReviewFile['slot']) => Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from(side)]);
const files: ReviewFile[] = (['front', 'back', 'certificate'] as const).map(slot => ({
  slot, content_type: 'image/jpeg', sha256: sha(image(slot)), bytes: image(slot).length,
}));

async function example(t: TestContext, proof: 'manual' | 'certificate' = 'certificate', submit = true) {
  const dir = mkdtempSync(join(tmpdir(), 'openfatture-operator-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const kv = new MemoryKV({ clock: () => date.getTime() });
  const repo = new Repository(kv, { clock: () => date.getTime() });
  const time = date.toISOString();
  await kv.put(companyItem(scope, { object: 'company', id: scope.company, account: scope.account, display_name: 'Sample',
    live_status: 'inactive', sandbox_only: false, vat_verification: { state: 'unverified' }, version: 1, created: time, updated: time }));
  const sample = createPresetProfile('forfettario_professional');
  await kv.put(profileItem(scope, { object: 'fiscal_profile', company: scope.company, livemode: true, version: 1, updated: time,
    profile: { ...sample, identity: { ...sample.identity, vat_number: vat, tax_code: cf } } }));
  for (const item of membershipItems(scope, owner, 'owner', time)) await kv.put(item);
  const target = async () => ({ scope, company: (await repo.company(scope))!, profile: (await repo.profile(scope))!, current: await readReview(repo, scope) });
  await prepareReview(repo, await target(), { id, owner, proof, files: files.slice(0, proof === 'manual' ? 2 : 3), privacy_version: '2026-12-07' }, date);
  if (submit) await ownerDecision(repo, await target(), owner, id, 'submit', date);
  const erased: string[] = [];
  const inbox: ReviewFiles = { forms: async () => [], complete: async () => true, erase: async request => { erased.push(request); } };
  const file = join(dir, id + '.json'), out = join(dir, 'decision.json');
  assert.equal(await listCases(kv, repo, dir, date), Number(submit));
  const options = { file, out, operatorArn, now: () => date, read: async (_: string, f: ReviewFile) => image(f.slot) };
  const run = (ask: Ask) => decideCase(repo, inbox, { ...options, ask });
  return { file, out, dir, kv, repo, options, inbox, erased, target, run };
}

test('operator commands have no direct approval flag and no case is a mandate', () => {
  for (const args of [['review-vat', '--reference', '/secure/case', '--out', '/secure/decision'], ['list-reviews', '--out', '/secure'], ['expire-reviews']]) {
    assert.equal(argumentsFor(args).command, args[0]);
    for (const option of ['--approve', '--vat', '--company', '--review']) assert.throws(() => argumentsFor([...args, option, 'other']));
  }
});
for (const proof of ['manual', 'certificate'] as const) {
  test('private ' + proof + ' inspection is transient and separate from any mandate', async t => {
    const { run, file, out, erased, repo, kv } = await example(t, proof);
    const ref = readFileSync(file, 'utf8');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!bindingReview.safeParse(JSON.parse(ref)).success);
    for (const text of [owner, 'sha256', vat, cf, 'proof/']) assert.ok(!ref.includes(text));
    let preview = '';
    const replies = ['inspect', 'match', proof === 'manual' ? 'ref_externalProof' : 'match', 'verified VVVVVV'];
    const result = await run(async prompt => {
      for (const text of [owner, vat, cf, 'proof/']) assert.ok(!prompt.includes(text));
      if (prompt.includes('/dev/shm/')) {
        preview = prompt.match(/\/dev\/shm\/openfatture-review-\w+/)![0]!;
        assert.equal(statSync(preview).mode & 0o777, 0o700);
        assert.equal(readdirSync(preview).length, proof === 'manual' ? 3 : 4);
        for (const entry of readdirSync(preview)) assert.equal(statSync(join(preview, entry)).mode & 0o777, 0o600);
        assert.equal(JSON.parse(readFileSync(join(preview, 'profile.json'), 'utf8')).vat_number, vat);
      }
      if (prompt.includes('Confirm VAT')) assert.ok(preview && !existsSync(preview));
      return replies.shift()!;
    });
    assert.deepEqual(result, { verdict: 'verified', erased: true });
    assert.deepEqual(erased, [id]);
    const decision = readFileSync(out, 'utf8');
    for (const text of [vat, cf, 'ref_externalProof', operatorArn, files[0]!.sha256]) assert.ok(!decision.includes(text));
    assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.ok(!bindingReview.safeParse(JSON.parse(decision)).success);
    assert.ok(JSON.stringify(kv.snapshot()).includes(sha(decision)));
    assert.equal((await repo.company(scope))?.live_status, 'inactive');
    assert.equal((await repo.company(scope))?.vat_verification.state, 'verified');
    assert.equal(await repo.directBinding(scope), undefined);
    await assert.rejects(loadCase(repo, file, date));
  });
}

test('a typed VAT number alone is never proof, and a tampered file, cancellation or existing record stops review', async t => {
  const { run, file, out, erased, repo, target } = await example(t, 'manual');
  const current = await loadCase(repo, file, date);
  await assert.rejects(withPreview(current, async () => Buffer.from('fake'), async () => assert.fail('must not inspect')));
  let preview = '';
  await assert.rejects(withPreview(current, async (_, file) => image(file.slot), async dir => { preview = dir; throw new Error('cancel'); }));
  assert.ok(preview && !existsSync(preview));
  for (const replies of [['inspect', 'match', vat], ['inspect', 'match', 'match'], ['inspect', 'match', 'ref_12345678', 'verified QQQQQQ'], ['']]) {
    await assert.rejects(run(async () => replies.shift()!), /cancelled/);
  }
  writeFileSync(out, 'untouched', { mode: 0o600 });
  const answer = ['reject', 'rejected VVVVVV'];
  await assert.rejects(run(async () => answer.shift()!), /EEXIST/);
  assert.equal(readFileSync(out, 'utf8'), 'untouched');
  assert.deepEqual(erased, []);
  assert.equal((await target()).company.vat_verification.state, 'pending');
});

test('rejecting an unreadable document never downloads, reserves or grants a VAT claim', async t => {
  const { options, inbox, kv, repo, target } = await example(t);
  const responses = ['reject', 'rejected VVVVVV'];
  inbox.erase = async () => { throw new Error('unavailable'); };
  const result = await decideCase(repo, inbox, { ...options, ask: async () => responses.shift()!, read: async () => assert.fail() });
  assert.deepEqual(result, { verdict: 'rejected', erased: false });
  assert.equal(await kv.get(keys.vatClaim(vat)), undefined);
  assert.equal((await target()).company.vat_verification.state, 'rejected');
  assert.deepEqual((await target()).current?.record.files, []);
});

test('withdrawal at the initial prompt blocks every file fetch even when S3 has not yet deleted the bytes', async t => {
  const { options, repo, target, inbox, out } = await example(t);
  let reads = 0;
  await assert.rejects(decideCase(repo, inbox, { ...options, ask: async () => {
    await ownerDecision(repo, await target(), owner, id, 'withdraw', date);
    return 'inspect';
  }, read: async () => { reads++; return image('front'); } }), /withdrawn/);
  assert.equal(reads, 0);
  assert.equal(existsSync(out), false);
});

test('withdrawal during download wipes the received bytes and prevents a preview', async t => {
  const { options, repo, target, inbox } = await example(t);
  const bytes = image('front');
  let prompts = 0;
  await assert.rejects(decideCase(repo, inbox, { ...options, ask: async () => { prompts++; return 'inspect'; },
    read: async () => {
      await ownerDecision(repo, await target(), owner, id, 'withdraw', date);
      return bytes;
    } }), /withdrawn/);
  assert.equal(prompts, 1);
  assert.ok(bytes.every(value => !value));
});

test('a withdrawal wins against an open preview and old references cannot read documents', async t => {
  const { run, file, erased, target, repo, kv } = await example(t);
  const responses = ['inspect', 'match', 'match', 'verified VVVVVV'];
  await assert.rejects(run(async prompt => {
    if (prompt.includes('Confirm VAT')) await ownerDecision(repo, await target(), owner, id, 'withdraw', date);
    return responses.shift()!;
  }));
  assert.equal(await kv.get(keys.vatClaim(vat)), undefined);
  await assert.rejects(loadCase(repo, file, date));
  assert.deepEqual(erased, []);
});

for (const submitted of [true, false]) test('expiry clears only due ' + (submitted ? 'requests' : 'uploads') + ' and is idempotent', async t => {
  const { kv, repo, target, erased, inbox } = await example(t, 'certificate', submitted);
  const due = date.getTime() + (submitted ? REVIEW_LIFETIME : UPLOAD_LIFETIME);
  assert.equal((await expireCases(kv, repo, inbox, new Date(due - 1))).expired, 0);
  assert.equal((await expireCases(kv, repo, inbox, new Date(due))).expired, 1);
  assert.equal((await expireCases(kv, repo, inbox, new Date(due))).expired, 0);
  assert.deepEqual(erased, [id]);
  const final = await target();
  assert.equal(final.company.vat_verification.state, 'unverified');
  assert.equal(final.current?.record.state, 'expired');
  assert.deepEqual(final.current?.record.files, []);
});

test('download pins the bucket owner, object name and exact storage metadata before reading bytes', async () => {
  const file = files[0]!;
  const good = { ContentLength: file.bytes, ContentType: file.content_type, ServerSideEncryption: 'AES256',
    ChecksumSHA256: Buffer.from(file.sha256, 'hex').toString('base64') };
  let reads = 0;
  for (const changed of [{ ContentLength: 0 }, { ContentType: 'text/html' }, { ChecksumSHA256: '' }, { ServerSideEncryption: '' }, {}]) {
    const reader = download({ send: async (command: { input: Record<string, unknown> }) => {
      assert.deepEqual(command.input, { ExpectedBucketOwner: '111111111111', Bucket: 'private', Key: 'proof/' + id + '/front', ChecksumMode: 'ENABLED' });
      return { ...good, ...changed, Body: { transformToByteArray: async () => { reads++; return image('front'); } } };
    } } as unknown as S3Client, 'private', '111111111111');
    if (Object.keys(changed).length) await assert.rejects(reader(id, file));
    else assert.deepEqual(await reader(id, file), image('front'));
  }
  assert.equal(reads, 1);
});
