import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { InvokeCommand } from '@aws-sdk/client-lambda';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { buildReceipt, sdiError } from '@openfatture/providers';
import { tenantScope } from '../../apps/api/src/repo/index.js';
import { inspectDelivery } from '../../apps/api/src/sdi/receipts.js';
import { captureArrival } from '../../apps/sdi-gateway/src/intake.js';
import { MemoryInbox, nextPeerPin, request, soap } from '../../apps/sdi-gateway/test/fixtures.js';
import { incomingTargets, recoveryTargets } from '../sdi-production/channel.js';
import { argumentsFor } from '../sdi-production.js';
import { receiptReview, recoverReceipt } from '../sdi-production/recovery.js';

const now = new Date('2027-01-02T03:04:05.678Z');
const profile = { account: '111111111111', region: 'eu-south-1', context: { sdiProviderContext: 'operator', sdiProdPeerSha256: nextPeerPin } };
const target = { bucket: 'inbox', queue: 'receipts', verifier: 'signature', kmsKey: 'key' };
const base = {
  account: 'acct_' + 'A'.repeat(26), company: 'cmp_' + 'B'.repeat(26),
  invoiceSha256: '1'.repeat(64), sdiId: '123456789012', receivedAt: now.toISOString(), outcome: 'RC' as const,
};
type Review = ReturnType<typeof receiptReview.parse>;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const name = 'IT00000000000_ABCDE.xml';
const scope = tenantScope({ account: base.account, company: base.company, mode: 'live' });
const invoice = 'inv_' + 'C'.repeat(26);
const file = { scope, invoice, number: 1, fileName: name, sha256: base.invoiceSha256 };

async function fixture(outcome: Review['outcome'] = 'RC') {
  const review = receiptReview.parse({ ...base, outcome });
  const result = buildReceipt({
    type: outcome, sdi_id: base.sdiId, invoice_file_name: name, hash: base.invoiceSha256,
    received_at: new Date('2027-01-01T10:00:00Z'), outcome_at: new Date('2027-01-01T11:00:00Z'),
    ...(outcome === 'NS' ? { errors: [sdiError('00423', 'validator')] } : {}),
  });
  const signed = Buffer.from(result.xml);
  const inbox = new MemoryInbox();
  const id = { RC: 0, MC: 1, NS: 2 }[outcome];
  const op = 'TrasmissioneFatture';
  const header = '<s:Header><WSCorIDSOAPHeader xmlns="http://www.ca.com/apm" CorID="private-trace"/></s:Header>';
  const xml = soap(op, id, { fields: '<IdentificativoSdI>' + base.sdiId + '</IdentificativoSdI><NomeFile>' + result.file_name
    + '</NomeFile><File>' + signed.toString('base64') + '</File>' }).replace('<s:Body>', header + '<s:Body>');
  const input = request(op, id, xml);
  const capture = async (text: string, at = base.receivedAt) => {
    const held = await captureArrival(inbox, 'operator', op, nextPeerPin, at, { ...input, body: Buffer.from(text) }, input.headers, false);
    await held.hold('soap_header_namespace');
  };
  await capture(xml);
  const keys: string[] = [], writes: string[] = [];
  const original = new Map(inbox.objects);
  const flags = { verified: true, conflict: false, sandbox: false, state: 'submitted', version: 1, key: 'key', failQueue: false, collision: false, applied: false };
  const ports = {
    s3: {
      async send(cmd: ListObjectsV2Command | GetObjectCommand | PutObjectCommand) {
        assert.equal(cmd.input.Bucket, target.bucket);
        if (cmd instanceof PutObjectCommand) {
          const key = cmd.input.Key!, body = cmd.input.Body as Buffer;
          assert.equal(cmd.input.SSEKMSKeyId, target.kmsKey);
          assert.equal(cmd.input.ServerSideEncryption, 'aws:kms');
          assert.equal(cmd.input.ChecksumSHA256, createHash('sha256').update(body).digest('base64'));
          assert.equal(cmd.input.IfNoneMatch, '*');
          assert.match(key, /^prod\/operator\/TrasmissioneFatture\/[a-zA-Z]+\/[a-f0-9]{64}\/(?:attachments\/file-[a-f0-9]{64}\.bin|manifest\.json)$/);
          writes.push(key.endsWith('.json') ? 'manifest' : 'part');
          if (flags.collision || inbox.objects.has(key)) {
            if (flags.collision) inbox.objects.set(key, Buffer.from('different'));
            throw Object.assign(new Error('occupied'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
          }
          inbox.objects.set(key, body);
          return {};
        }
        assert.equal(cmd.input.ExpectedBucketOwner, profile.account);
        if (cmd instanceof ListObjectsV2Command) {
          const { Prefix, ContinuationToken } = cmd.input;
          assert.equal(Prefix, 'prod/operator/intake/TrasmissioneFatture/held/2027-01-02/');
          const all = [...inbox.objects.keys()].filter(k => k.startsWith(Prefix));
          const start = Number(ContinuationToken ?? 0), more = start + 1 < all.length;
          return { Contents: all.slice(start, start + 1).map(Key => ({ Key })), IsTruncated: more, NextContinuationToken: more ? String(start + 1) : undefined };
        }
        assert.ok(cmd instanceof GetObjectCommand);
        assert.equal(cmd.input.ChecksumMode, 'ENABLED');
        const data = inbox.objects.get(cmd.input.Key!)!;
        return { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: flags.key, ContentLength: data.length, Body: { transformToByteArray: async () => data },
          ChecksumSHA256: createHash('sha256').update(data).digest('base64') };
      },
    },
    lambda: { async send(cmd: InvokeCommand) {
      assert.ok(cmd instanceof InvokeCommand);
      assert.equal(cmd.input.FunctionName, target.verifier);
      assert.equal(cmd.input.InvocationType, 'RequestResponse');
      assert.deepEqual(JSON.parse(Buffer.from(cmd.input.Payload as Buffer).toString()), { receivedAt: base.receivedAt, xml: signed.toString('base64') });
      return { Payload: Buffer.from(JSON.stringify({ valid: flags.verified })), StatusCode: 200 };
    } },
    sqs: { async send(cmd: SendMessageCommand) {
      assert.ok(cmd instanceof SendMessageCommand);
      assert.equal(cmd.input.QueueUrl, target.queue);
      const message = JSON.parse(cmd.input.MessageBody!);
      assert.deepEqual(Object.keys(message), ['key']);
      assert.ok(inbox.objects.has(message.key) && message.key.endsWith('/manifest.json'));
      writes.push('queue');
      if (flags.failQueue) throw new Error('queue down');
      keys.push(message.key);
      return { MessageId: 'ack' };
    } },
    kv: { async get(key: { pk: string; sk: string }) {
      if (key.sk === 'META') return { account: scope.account, sandbox_only: flags.sandbox };
      return { ...file, ...scope, sdiId: flags.conflict && key.pk.startsWith('PREF#') ? '7' : base.sdiId };
    } },
    ledger: {
      async sentFile(filename: string, digest: string) {
        assert.equal(filename, file.fileName);
        assert.equal(digest, file.sha256);
        return file;
      },
      async load() {
        const dedupe_key = 'sdicoop:' + outcome + ':' + base.sdiId;
        return { stored: { version: flags.version, attempt: {
          sdi_id: base.sdiId, file_name: name, prepared: { sha256: file.sha256 }, adapter: 'sdi-direct', state: flags.state,
          applied: flags.applied ? [dedupe_key] : [], notifications: flags.applied ? [{ dedupe_key, xml: { sha256: hash(signed) } }] : [],
        } } };
      },
    },
  } as unknown as Parameters<typeof recoverReceipt>[3];
  const run = (approval?: string, override: Partial<Review> = {}) =>
    recoverReceipt(profile, target, { ...review, ...override }, ports, approval, now);
  const preview = async () => {
    const answer = await run();
    assert.equal(answer.status, 'ready');
    assert.match(answer.digest, /^[a-f0-9]{64}$/);
    return answer.digest;
  };
  return { preview, run, writes, flags, original, inbox, capture, keys, xml, signed };
}

test('receipt recovery requires a private review and an explicit digest for a write', () => {
  const args = ['--review', '/private/record.json'];
  assert.equal(argumentsFor(['preview-receipt', ...args]).command, 'preview-receipt');
  assert.equal(argumentsFor(['recover-receipt', ...args, '--confirm', 'f'.repeat(64)]).command, 'recover-receipt');
  for (const bad of [['recover-receipt', ...args], ['recover-receipt', ...args, '--confirm', 'yes'],
    ['preview-receipt', ...args, '--confirm', 'f'.repeat(64)], ['recover-receipt', ...args, '--key', 'elsewhere']]) {
    assert.throws(() => argumentsFor(bad));
  }
  for (const patch of [{ sdiId: '0123' }, { receivedAt: '2027-01-02' }, { invoiceSha256: '' }, { outcome: 'PA' },
    { key: 'arbitrary' }, { queue: 'other' }, { peerSha256: '0'.repeat(64) }, { xml: 'operator-input' }]) {
    assert.equal(receiptReview.safeParse({ ...base, ...patch }).success, false);
  }
});

for (const outcome of ['RC', 'MC', 'NS'] as const) test(outcome + ' uses the normal consumer format and original provenance', async () => {
  const t = await fixture(outcome);
  const digest = await t.preview();
  assert.deepEqual(t.writes, []);
  assert.deepEqual(await t.run(digest), { status: 'queued', outcome, receivedAt: base.receivedAt });
  assert.deepEqual(t.writes, ['part', 'manifest', 'queue']);
  for (const [k, v] of t.original) assert.ok(t.inbox.objects.get(k)?.equals(v));
  const result = await inspectDelivery(t.keys[0]!, {
    providerContext: 'operator', pins: nextPeerPin,
    read: async key => t.inbox.objects.get(key)!,
    verify: async (bytes, at) => bytes.equals(t.signed) && at === base.receivedAt,
  }, now);
  assert.ok(result.kind === 'receipt' && result.message.type === outcome);
  assert.equal(result.hash, base.invoiceSha256);
  assert.equal(result.receivedAt, base.receivedAt);
  assert.ok(!t.inbox.objects.get(t.keys[0]!)!.includes('private-trace'));
  t.flags.applied = true;
  t.flags.state = { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' }[outcome];
  assert.equal((await t.run(digest)).status, 'already_applied');
  assert.equal(t.keys.length, 1);
});

test('rejects stale approvals, bad signature, key, routing, outcome, tenant and conflicting submissions before writing', async () => {
  const t = await fixture();
  const approval = await t.preview();
  await assert.rejects(t.run('9'.repeat(64)), /Preview/);
  for (const override of [{ account: 'acct_' + 'Z'.repeat(26) }, { company: 'cmp_' + 'Z'.repeat(26) },
    { invoiceSha256: '0'.repeat(64) }, { outcome: 'MC' as const }, { receivedAt: '2027-01-02T03:04:05.679Z' }, { sdiId: '777' }]) {
    await assert.rejects(t.run(approval, override));
  }
  for (const change of [{ verified: false }, { key: 'wrong' }, { conflict: true }, { sandbox: true }, { version: 2 },
    { state: 'rejected' }, { state: 'delivered' }, { state: 'reconciling' }]) {
    const before = { ...t.flags };
    Object.assign(t.flags, change);
    await assert.rejects(t.run(approval));
    Object.assign(t.flags, before);
  }
  await t.capture(t.xml.replace('private-trace', 'new-trace'));
  await assert.rejects(t.run(approval), /Ambiguous/);
  assert.deepEqual(t.writes, []);
});

test('unreadable traces stay held and no capture can be edited to pass the preview', async () => {
  const t = await fixture();
  const at = '2027-01-02T03:04:05.000Z';
  await t.capture(t.xml.replace('CorID=', 's:mustUnderstand="1" CorID='), at);
  await assert.rejects(t.run(undefined, { receivedAt: at }), /requirement/);
  const raw = [...t.original.keys()].find(k => k.includes('/raw/'))!;
  t.inbox.objects.set(raw, Buffer.alloc(t.original.get(raw)!.length));
  await assert.rejects(t.preview(), /wire data/);
  assert.deepEqual(t.writes, []);
});

test('a different first writer aborts before the manifest, while an uncertain queue handoff can retry immutable bytes', async () => {
  const bad = await fixture();
  const digest = await bad.preview();
  bad.flags.collision = true;
  await assert.rejects(bad.run(digest), /differs/);
  assert.deepEqual(bad.writes, ['part']);
  const t = await fixture();
  const approved = await t.preview();
  t.flags.failQueue = true;
  await assert.rejects(t.run(approved), /queue down/);
  t.flags.failQueue = false;
  await t.run(approved);
  assert.deepEqual(t.writes, ['part', 'manifest', 'queue', 'part', 'manifest', 'queue']);
  assert.equal(t.keys.length, 1);
  assert.equal(t.inbox.objects.size, t.original.size + 2);
});

test('only the deployed receiver, protected ledger, signature verifier and enabled receipt queue can be used', () => {
  const queue = 'https://sqs.eu-south-1.amazonaws.com/' + profile.account + '/receipt';
  const verifier = 'Openfatture-prod-App-SdiSignature-A';
  const key = 'arn:aws:kms:eu-south-1:' + profile.account + ':key/production';
  const ingress = {
    PeerTruststoreArn: 'trust', ProductionInboxBucket: target.bucket, ProductionReceiptsQueue: queue,
    ProductionDeadLettersQueue: 'dead', ProductionReceiverServiceName: 'service',
  };
  const app = { SdiSignatureFunctionName: verifier, SdiReceiptFunctionName: 'consumer' };
  const resources = [
    ['ElasticLoadBalancingV2::Listener', 'IngressMutualTls', 'listener'],
    ['ElasticLoadBalancingV2::TargetGroup', 'IngressMutualTlsProductionSoapOnlyGroup', 'group'],
    ['ECS::Cluster', 'Cluster', 'cluster'], ['S3::Bucket', 'ProductionInbox', target.bucket],
    ['SQS::Queue', 'ProductionReceipts', queue], ['KMS::Key', 'ProductionInboxKey', 'production'],
  ].map(([type, LogicalResourceId, PhysicalResourceId]) => ({ ResourceType: 'AWS::' + type, LogicalResourceId, PhysicalResourceId }));
  const common = { SDI_PROVIDER_CONTEXT: 'operator', SDI_PROD_PEER_SHA256: nextPeerPin };
  const env = {
    ...common, SDI_ENVIRONMENT: 'prod', SDI_PROXY_MODE: 'alb', SDI_ARTIFACTS_BUCKET: target.bucket,
    SDI_RECEIPT_QUEUE: queue, SDI_KMS_KEY_ID: key,
  };
  const worker = { ...common, SDI_STAGE: 'prod', SDI_INBOX_BUCKET: target.bucket, SDI_SIGNATURE_FUNCTION: verifier, TABLE_NAME: 'ledger' };
  const mapping = { State: 'Enabled' };
  const metrics = { ApproximateNumberOfMessages: '0', ApproximateNumberOfMessagesNotVisible: '0', QueueArn: 'receipts' };
  const checked = (incoming = false) => (incoming ? incomingTargets : recoveryTargets)(([, action]) => {
    const fixtures: Record<string, unknown> = {
      'list-stack-resources': { StackResourceSummaries: resources },
      'describe-listeners': { Listeners: [{ MutualAuthentication: { Mode: 'verify', IgnoreClientCertificateExpiry: false, TrustStoreArn: 'trust' } }] },
      'describe-trust-stores': { TrustStores: [{ Status: 'ACTIVE', NumberOfCaCertificates: 2 }] },
      'describe-rules': { Rules: [{ Actions: [{ TargetGroupArn: 'group' }], Conditions: [
        { Field: 'path-pattern', PathPatternConfig: { Values: ['/prod/RicezioneFatture', '/prod/TrasmissioneFatture'] } },
        { Field: 'http-request-method', HttpRequestMethodConfig: { Values: ['POST'] } },
      ] }] },
      'describe-services': { services: [{ status: 'ACTIVE', desiredCount: 2, runningCount: 2, pendingCount: 0, deployments: [{ rolloutState: 'COMPLETED' }] }] },
      'describe-task-definition': { taskDefinition: { containerDefinitions: [{ environment: Object.entries(env).map(([name, value]) => ({ name, value })) }] } },
      'describe-target-health': { TargetHealthDescriptions: Array(2).fill({ TargetHealth: { State: 'healthy' } }) },
      'get-function-configuration': { State: 'Active', LastUpdateStatus: 'Successful', Handler: 'index.receiptHandler', Environment: { Variables: worker } },
      'get-queue-attributes': { Attributes: metrics },
      'list-event-source-mappings': { EventSourceMappings: [mapping] },
    };
    assert.ok(Object.hasOwn(fixtures, action));
    return JSON.stringify(fixtures[action]);
  }, profile, ingress, app, 'ledger');
  assert.deepEqual(checked(), { bucket: target.bucket, queue, kmsKey: key, verifier });
  metrics.ApproximateNumberOfMessages = '1';
  assert.throws(() => checked());
  assert.deepEqual(checked(true), { bucket: target.bucket, queue, kmsKey: key, deadLetters: 1 });
  metrics.ApproximateNumberOfMessages = '0';
  for (const [object, field, invalid] of [
    [env, 'SDI_KMS_KEY_ID', 'other'], [worker, 'SDI_PROVIDER_CONTEXT', 'other'], [worker, 'TABLE_NAME', 'other'],
    [mapping, 'State', 'Disabled'], [metrics, 'ApproximateNumberOfMessages', '1'], [resources[4]!, 'PhysicalResourceId', 'other'],
  ] as [Record<string, string>, string, string][]) {
    const original = object[field];
    object[field] = invalid;
    assert.throws(() => checked());
    if (object !== metrics) assert.throws(() => checked(true));
    object[field] = original;
  }
  app.SdiSignatureFunctionName = worker.SDI_SIGNATURE_FUNCTION = 'Openfatture-prod-App-SdiSender-A';
  assert.throws(() => checked(), /verifier/);
  assert.throws(() => checked(true), /verifier/);
});
