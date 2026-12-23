import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { MemoryKV } from '@openfatture/storage';
import { changeDirectBinding, keys, tenantScope } from '../../apps/api/src/repo/index.js';
import { SdiLedger } from '../../apps/api/src/repo/sdi-direct.js';
import { consumeReceipt } from '../../apps/api/src/sdi/receipts.js';
import { harness, pathF } from '../../apps/api/test/support/companies.js';
import { captureArrival } from '../../apps/sdi-gateway/src/intake.js';
import { decodeTransport, receiptObjects } from '../../apps/sdi-gateway/src/gateway.js';
import { MemoryInbox, name, nextPeerPin, request, soap } from '../../apps/sdi-gateway/test/fixtures.js';
import { argumentsFor } from '../sdi-production.js';
import { incomingInbox, incomingReview, recoverIncoming } from '../sdi-production/incoming.js';

const now = new Date('2027-01-02T03:04:05.678Z');
const day = now.toISOString().slice(0, 10);
const sdiId = '123456789012';
const vat = '12345678903';
const taxCode = 'RSSMRA85T10A562S';
const code = 'XY123AB';
const service = 'RicezioneFatture';
const profile = { account: '111111111111', region: 'eu-south-1', context: {
  sdiProviderContext: 'operator', sdiProdPeerSha256: nextPeerPin, sdiRecipientCode: code,
} };
const target = { bucket: 'inbox', queue: 'receipts', kmsKey: 'key', deadLetters: 1 };
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const original = readFileSync(new URL('../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8');
const invoice = Buffer.from(original.replaceAll('73635221994', vat).replace('SBX0000', code));
const metadata = Buffer.from('<m:FileMetadati xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" versione="1.0">' +
  '<IdentificativoSdI>' + sdiId + '</IdentificativoSdI><NomeFile>' + name + '</NomeFile><Hash>' + sha(invoice) +
  '</Hash><CodiceDestinatario>' + code + '</CodiceDestinatario><Formato>FPR12</Formato><TentativiInvio>1</TentativiInvio><MessageId>123456789</MessageId></m:FileMetadati>');

async function fixture(t: TestContext) {
  const inbox = new MemoryInbox();
  const kv = new MemoryKV();
  const api = harness(kv, { directSdi: true, recipientCode: code });
  t.after(() => api.app.close());
  const c = await api.create('owner', pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: vat, tax_code: taxCode } } }));
  const scope = tenantScope({ account: c.account, company: c.id, mode: 'live' });
  const repo = api.repository;
  const bind = async (action: 'activate' | 'suspend' | 'resume') => changeDirectBinding(repo, scope, {
    action, vat, taxCode, evidenceSha256: 'a'.repeat(64), companyVersion: (await repo.company(scope))!.version,
    profileVersion: (await repo.profile(scope))!.version,
  }, now);
  const input = request(service, 0, soap(service, 0, { file: invoice, metadata }));
  const capture = async (body: Buffer, time: Date) => captureArrival(inbox, 'operator', service, nextPeerPin, time.toISOString(),
    { ...input, body }, input.headers, false);
  await capture(input.body, now);
  const arrival = [...inbox.objects.keys()].find(key => key.includes('/arrivals/'))!;
  const receipt = decodeTransport(service, input.body, input.headers, false, 'prod');
  const { manifest, parts } = receiptObjects(receipt, {
    environment: 'prod', providerContext: 'operator', peerSha256: nextPeerPin, receivedAt: now.toISOString(),
  });
  const complete = async () => { for (const object of [...parts, manifest]) await inbox.putImmutable(object); };
  const writes: string[] = [];
  const flags = { kms: target.kmsKey, loop: false, accepted: true, forbidden: false };
  const s3 = { async send(cmd: ListObjectsV2Command | GetObjectCommand) {
    assert.equal(cmd.input.Bucket, target.bucket);
    assert.equal(cmd.input.ExpectedBucketOwner, profile.account);
    if (cmd instanceof ListObjectsV2Command) {
      assert.equal(cmd.input.Prefix, 'prod/operator/intake/RicezioneFatture/arrivals/' + day + '/');
      const names = [...inbox.objects.keys()].filter(k => k.startsWith(cmd.input.Prefix!));
      const i = Number(cmd.input.ContinuationToken ?? '0');
      return { Contents: names.slice(i, i + 1).map(Key => ({ Key })), IsTruncated: flags.loop || i + 1 < names.length,
        NextContinuationToken: flags.loop ? '1' : String(i + 1) };
    }
    assert.ok(cmd instanceof GetObjectCommand);
    assert.equal(cmd.input.ChecksumMode, 'ENABLED');
    if (flags.forbidden) throw Object.assign(new Error('private file'), { name: 'AccessDenied' });
    const data = inbox.objects.get(cmd.input.Key!);
    if (!data) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
    return { Body: { transformToByteArray: async () => data }, ContentLength: data.length, ServerSideEncryption: 'aws:kms', SSEKMSKeyId: flags.kms,
      ChecksumSHA256: createHash('sha256').update(data).digest('base64') };
  } };
  const sqs = { async send(cmd: SendMessageCommand) {
    assert.ok(cmd instanceof SendMessageCommand);
    assert.equal(cmd.input.QueueUrl, target.queue);
    assert.deepEqual(JSON.parse(cmd.input.MessageBody!), { key: manifest.key });
    writes.push(cmd.input.MessageBody!);
    return flags.accepted ? { MessageId: 'message' } : {};
  } };
  const ports = { s3, kv, repo, sqs } as unknown as Parameters<typeof recoverIncoming>[3];
  const review = incomingReview.parse({ account: c.account, company: c.id, sdiId, authorityAtReceipt: true,
    day, arrivalSha256: arrival.slice(-69, -5), evidenceSha256: '7'.repeat(64) });
  const list = (config = profile) => incomingInbox(config, target, day, ports, now);
  const run = (approval?: string, inputReview = review) => recoverIncoming(profile, target, inputReview, ports, approval, now);
  const preview = async () => {
    const result = await run();
    assert.equal(result.status, 'ready');
    return result.digest;
  };
  const consume = () => consumeReceipt(new SdiLedger(kv), manifest.key, {
    providerContext: 'operator', pins: nextPeerPin, recipientCode: code, read: async key => inbox.objects.get(key)!,
    verify: async () => { throw new Error('No signature service for incoming invoices'); },
  });
  return { kv, scope, review, capture, input, bind, complete, inbox, manifest, parts, list, writes, run, preview, consume, flags };
}

test('operator inventory follows an unclaimed delivery across activation, suspension, recovery and duplicate receipt', async t => {
  const f = await fixture(t);
  const status = async () => (await f.list()).rows[0]!.status;
  assert.equal(await status(), 'missing_manifest');
  await f.complete();
  const originals = new Map(f.inbox.objects);
  assert.equal(await status(), 'unclaimed_buyer');
  await assert.rejects(() => f.run(), /No pending/);
  await f.bind('activate');
  assert.equal(await status(), 'pending');
  const prior = await f.preview();
  await f.bind('suspend');
  assert.equal(await status(), 'inactive_buyer');
  await assert.rejects(() => f.run(prior), /No pending/);
  await f.bind('resume');
  await assert.rejects(() => f.run(prior), /Preview/);
  const digest = await f.preview();
  assert.notEqual(digest, prior);
  for (const secret of [vat, taxCode, sdiId, f.scope.account, f.scope.company, name, sha(invoice), 'operator/']) {
    assert.ok(!JSON.stringify(await f.list()).includes(secret));
    assert.ok(!JSON.stringify(await f.run()).includes(secret));
  }
  assert.equal(f.writes.length, 0);
  assert.equal((await f.run(digest)).status, 'queued');
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.inbox.objects, originals);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  assert.equal(await f.consume(), 'received');
  assert.equal(await f.consume(), 'duplicate');
  assert.equal(await status(), 'recorded');
  assert.equal((await f.run(digest)).status, 'recorded');
  await assert.rejects(() => f.run(digest, { ...f.review, company: 'cmp_' + 'X'.repeat(26) }), /No pending/);
  assert.equal(f.writes.length, 1);
});

test('inventory checks every page, classifies malformed arrivals and does not treat retries as new documents', async t => {
  const f = await fixture(t);
  await f.complete();
  await f.bind('activate');
  await f.capture(f.input.body, new Date(now.getTime() - 1000));
  await f.capture(Buffer.from('<bad/>'), new Date(now.getTime() - 2000));
  for (const [i, extension] of ['.xml.p7m', '.zip'].entries()) {
    await f.capture(Buffer.from(f.input.body.toString().replace(name, name.slice(0, -4) + extension)),
      new Date(now.getTime() - 3000 - i * 1000));
  }
  const result = await f.list();
  assert.equal(result.arrivals, 5);
  assert.equal(result.unresolved, 5);
  assert.deepEqual(result.rows.map(row => row.status), ['unsupported_container', 'unsupported_container', 'decode_failed', 'pending', 'pending']);
  assert.deepEqual(f.writes, []);
  f.flags.loop = true;
  await assert.rejects(f.list, /Incomplete incoming inventory/);
  f.flags.loop = false;
  f.flags.forbidden = true;
  await assert.rejects(f.list, { name: 'AccessDenied' });
});

test('a different channel, invalid evidence, wrong owner, missing proof and uncertain queue result fail closed', async t => {
  const f = await fixture(t);
  await f.complete();
  await f.bind('activate');
  const channel = { ...profile, context: { ...profile.context, sdiRecipientCode: 'XY123AC' } };
  assert.equal((await f.list(channel)).rows[0]!.status, 'channel_mismatch');
  const token = await f.preview();
  for (const replacement of [
    { account: 'acct_' + 'B'.repeat(26) }, { company: 'cmp_' + 'B'.repeat(26) }, { sdiId: '99' }, { arrivalSha256: '0'.repeat(64) },
    { evidenceSha256: '9'.repeat(64) }, { authorityAtReceipt: false }, { key: f.manifest.key },
  ]) await assert.rejects(() => f.run(token, { ...f.review, ...replacement } as typeof f.review));
  assert.deepEqual(f.writes, []);
  f.flags.accepted = false;
  await assert.rejects(() => f.run(token), /uncertain/);
  assert.equal(f.writes.length, 1);
});

test('tampered attachment, capture, encryption or pointer cannot be queued', async t => {
  const f = await fixture(t);
  await f.complete();
  await f.bind('activate');
  const token = await f.preview();
  const mt = f.parts[1]!;
  f.inbox.objects.set(mt.key, Buffer.alloc(mt.data.length));
  assert.equal((await f.list()).rows[0]!.status, 'invalid_manifest');
  await assert.rejects(() => f.run(token));
  f.inbox.objects.set(mt.key, mt.data);
  f.flags.kms = 'other';
  assert.equal((await f.list()).rows[0]!.status, 'invalid_capture');
  await assert.rejects(() => f.run(token));
  f.flags.kms = target.kmsKey;
  await f.kv.put({ ...keys.pointer('SDIID', 'sdicoop_in', 'prod', sdiId), account: f.scope.account, company: f.scope.company, fileName: name, sha256: '8'.repeat(64) });
  assert.equal((await f.list()).rows[0]!.status, 'conflict');
  await assert.rejects(() => f.run(token));
  const raw = [...f.inbox.objects.keys()].find(k => k.includes('/raw/'))!;
  f.inbox.objects.set(raw, Buffer.from('different'));
  assert.equal((await f.list()).rows[0]!.status, 'invalid_capture');
  assert.deepEqual(f.writes, []);
});

test('operator commands accept no arbitrary object, tenant, XML or queue argument', () => {
  assert.equal(argumentsFor(['incoming', '--day', day]).command, 'incoming');
  assert.equal(argumentsFor(['preview-incoming', '--review', '/secure/input.json']).command, 'preview-incoming');
  assert.equal(argumentsFor(['recover-incoming', '--review', 'case', '--confirm', '4'.repeat(64)]).command, 'recover-incoming');
  for (const args of [['incoming'], ['preview-incoming', '--review', 'case', '--confirm', '4'.repeat(64)],
    ['recover-incoming', '--review', 'case'], ['recover-incoming', '--review', 'case', '--confirm', 'yes'],
    ['recover-incoming', '--company', 'x', '--review', 'case', '--confirm', '4'.repeat(64)]]) assert.throws(() => argumentsFor(args));
});
