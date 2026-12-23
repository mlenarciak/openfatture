/** Read-only production intake diagnostics. Never enqueue, write, print XML or accept caller-selected object keys. */
import { createHash } from 'node:crypto';
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { decodeTransport, faultCategory } from '../../apps/sdi-gateway/src/gateway.js';
import { intakePrefix } from '../../apps/sdi-gateway/src/intake.js';
import { parsePeerPins, peerPinActive, splitPeerPinList } from '../../apps/sdi-gateway/src/peer-pins.js';
import { GatewayError, MAX_WIRE_BYTES, type Service } from '../../apps/sdi-gateway/src/types.js';
import type { Profile } from './channel.js';
import { ensure } from './identity.js';

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const base = { schemaVersion: z.literal(1) };
const marker = z.strictObject({
  ...base, arrivalSha256: hex,
  category: z.enum(['http_header', 'content_encoding', 'soap_action', 'soap_header_requirement', 'soap_header_namespace',
    'soap_header_attribute', 'soap_header_structure', 'soap_header_limit', 'soap_header', 'mime', 'attachment', 'xml',
    'soap_attribute', 'soap_operation', 'soap_field', 'soap_envelope', 'decoder']),
});
const arrival = z.strictObject({
  ...base, environment: z.literal('prod'), providerContext: z.string(), service: z.enum(['TrasmissioneFatture', 'RicezioneFatture']),
  peerSha256: hex, receivedAt: z.iso.datetime(), wireSha256: hex, size: z.int().positive().max(MAX_WIRE_BYTES),
  duplicateHeader: z.boolean(),
  headers: z.strictObject({ 'content-type': z.string().optional(), soapaction: z.string().optional(), 'content-encoding': z.string().optional() }),
});
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export type Reader = Pick<S3Client, 'send'>;
type Inbox = { Bucket: string; ExpectedBucketOwner: string };

export async function readChecked(s3: Reader, common: Inbox, Key: string, limit: number, kmsKey?: string) {
  const object = await s3.send(new GetObjectCommand({ ...common, Key, ChecksumMode: 'ENABLED' }));
  ensure(object.Body && object.ContentLength && object.ContentLength <= limit && object.ServerSideEncryption === 'aws:kms'
    && (!kmsKey || object.SSEKMSKeyId === kmsKey), 'Invalid capture metadata');
  const data = Buffer.from(await object.Body.transformToByteArray());
  ensure(object.ContentLength === data.length && object.ChecksumSHA256 === createHash('sha256').update(data).digest('base64'), 'Invalid capture checksum');
  return data;
}

/** An operator may select a day and arrival digest, never the object key, tenant or peer. */
export async function readArrival(s3: Reader, profile: Profile, bucket: string, service: Service, day: string, digest: string, now: Date, kmsKey?: string) {
  const context = profile.context.sdiProviderContext;
  ensure(typeof context === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(context) && z.iso.date().safeParse(day).success &&
    hex.safeParse(digest).success, 'Expected a channel, UTC day and arrival digest');
  const root = intakePrefix(context, service);
  const pins = parsePeerPins(splitPeerPinList(String(profile.context.sdiProdPeerSha256)), 'SDI_PROD_PEER_SHA256');
  const common = { Bucket: bucket, ExpectedBucketOwner: profile.account };
  const get = (key: string, limit: number) => readChecked(s3, common, key, limit, kmsKey);
  const record = await get(root + 'arrivals/' + day + '/' + digest + '.json', 384 * 1024);
  ensure(sha(record) === digest, 'Invalid arrival digest');
  const a = arrival.parse(JSON.parse(record.toString()));
  const time = Date.parse(a.receivedAt);
  ensure(a.service === service && a.providerContext === context && a.receivedAt.startsWith(day + 'T')
    && time <= now.getTime() + 120000 && pins.some(p => p.sha256 === a.peerSha256 && peerPinActive(p, time)), 'Untrusted arrival');
  return { arrival: a, body: async () => {
    const wire = await get(root + 'raw/' + a.wireSha256 + '.bin', a.size);
    ensure(wire.length === a.size && sha(wire) === a.wireSha256, 'Invalid wire data');
    return wire;
  } };
}

async function* heldRecords(s3: Reader, profile: Profile, bucket: string, day: string, services: Service[], now: Date, kmsKey?: string) {
  const context = profile.context.sdiProviderContext;
  ensure(typeof context === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(context) && z.iso.date().safeParse(day).success, 'Expected a channel and a UTC day');
  const common = { Bucket: bucket, ExpectedBucketOwner: profile.account };
  const get = (key: string, limit: number) => readChecked(s3, common, key, limit, kmsKey);
  for (const service of services) {
    const root = intakePrefix(context, service);
    const Prefix = root + 'held/' + day + '/';
    let token: string | undefined;
    do {
      const page = await s3.send(new ListObjectsV2Command({ ...common, Prefix, ContinuationToken: token }));
      for (const { Key } of page.Contents ?? []) {
        ensure(Key && Key.startsWith(Prefix) && /^[a-f0-9]{64}\.json$/.test(Key.slice(Prefix.length)), 'Invalid hold key');
        const hold = marker.parse(JSON.parse((await get(Key, 1024)).toString()));
        ensure(Key === Prefix + hold.arrivalSha256 + '.json', 'Invalid hold reference');
        yield { hold, ...await readArrival(s3, profile, bucket, service, day, hold.arrivalSha256, now, kmsKey) };
      }
      ensure(!page.IsTruncated || (page.NextContinuationToken && page.NextContinuationToken !== token), 'Incomplete hold list');
      token = page.NextContinuationToken;
    } while (token);
  }
}

export async function inspectHeld(s3: Reader, profile: Profile, bucket: string, day: string, now = new Date()) {
  const rows = [];
  for await (const { hold, arrival: a, body } of heldRecords(s3, profile, bucket, day, ['TrasmissioneFatture', 'RicezioneFatture'], now)) {
    const wire = await body();
    let decoder: string;
    try {
      decodeTransport(a.service, wire, a.headers, a.duplicateHeader, 'prod');
      decoder = 'decodable';
    } catch (error) {
      decoder = error instanceof GatewayError ? faultCategory(error) : 'decoder';
    }
    rows.push({ service: a.service, receivedAt: a.receivedAt, bytes: a.size, original: hold.category, decoder });
  }
  return { day, count: rows.length, rows };
}

/** Match one server timestamp across every page before opening any notification body. */
export async function heldNotification(s3: Reader, profile: Profile, bucket: string, kmsKey: string, at: string, now: Date) {
  ensure(kmsKey && z.iso.datetime({ precision: 3 }).safeParse(at).success, 'Expected one UTC arrival timestamp and the inbox key');
  let match;
  for await (const record of heldRecords(s3, profile, bucket, at.slice(0, 10), ['TrasmissioneFatture'], now, kmsKey)) {
    if (record.arrival.receivedAt !== at) continue;
    ensure(!match, 'Ambiguous arrival time');
    match = record;
  }
  ensure(match, 'No matching production notification on hold');
  return { ...match, wire: await match.body() };
}
