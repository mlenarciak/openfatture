/** Read-only production intake diagnostics. Never enqueue, write, print XML or accept caller-selected object keys. */
import { createHash } from 'node:crypto';
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { decodeTransport, faultCategory } from '../../apps/sdi-gateway/src/gateway.js';
import { intakePrefix } from '../../apps/sdi-gateway/src/intake.js';
import { parsePeerPins, peerPinActive, splitPeerPinList } from '../../apps/sdi-gateway/src/peer-pins.js';
import { GatewayError, MAX_WIRE_BYTES } from '../../apps/sdi-gateway/src/types.js';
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
export async function inspectHeld(s3: Pick<S3Client, 'send'>, profile: Profile, bucket: string, day: string, now = new Date()) {
  const context = profile.context.sdiProviderContext;
  ensure(typeof context === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(context) && z.iso.date().safeParse(day).success, 'Expected a channel and a UTC day');
  const pins = parsePeerPins(splitPeerPinList(String(profile.context.sdiProdPeerSha256)), 'SDI_PROD_PEER_SHA256');
  const common = { Bucket: bucket, ExpectedBucketOwner: profile.account };
  const get = async (Key: string, limit: number) => {
    const object = await s3.send(new GetObjectCommand({ ...common, Key, ChecksumMode: 'ENABLED' }));
    ensure(object.Body && object.ContentLength && object.ContentLength <= limit && object.ServerSideEncryption === 'aws:kms', 'Invalid capture metadata');
    const data = Buffer.from(await object.Body.transformToByteArray());
    ensure(object.ContentLength === data.length && object.ChecksumSHA256 === createHash('sha256').update(data).digest('base64'), 'Invalid capture checksum');
    return data;
  };
  const rows = [];
  for (const service of ['TrasmissioneFatture', 'RicezioneFatture'] as const) {
    const root = intakePrefix(context, service);
    const Prefix = root + 'held/' + day + '/';
    let token: string | undefined;
    do {
      const page = await s3.send(new ListObjectsV2Command({ ...common, Prefix, ContinuationToken: token }));
      for (const { Key } of page.Contents ?? []) {
        ensure(Key && Key.startsWith(Prefix) && /^[a-f0-9]{64}\.json$/.test(Key.slice(Prefix.length)), 'Invalid hold key');
        const hold = marker.parse(JSON.parse((await get(Key, 1024)).toString()));
        ensure(Key === Prefix + hold.arrivalSha256 + '.json', 'Invalid hold reference');
        const record = await get(root + 'arrivals/' + day + '/' + hold.arrivalSha256 + '.json', 384 * 1024);
        ensure(sha(record) === hold.arrivalSha256, 'Invalid arrival digest');
        const a = arrival.parse(JSON.parse(record.toString()));
        const time = Date.parse(a.receivedAt);
        ensure(a.service === service && a.providerContext === context && a.receivedAt.startsWith(day + 'T')
          && time <= now.getTime() + 120000 && pins.some(p => p.sha256 === a.peerSha256 && peerPinActive(p, time)), 'Untrusted arrival');
        const wire = await get(root + 'raw/' + a.wireSha256 + '.bin', a.size);
        ensure(wire.length === a.size && sha(wire) === a.wireSha256, 'Invalid wire data');
        let decoder: string;
        try {
          decodeTransport(service, wire, a.headers, a.duplicateHeader, 'prod');
          decoder = 'decodable';
        } catch (error) {
          decoder = error instanceof GatewayError ? faultCategory(error) : 'decoder';
        }
        rows.push({ service, receivedAt: a.receivedAt, bytes: a.size, original: hold.category, decoder });
      }
      token = page.NextContinuationToken;
      ensure(!page.IsTruncated || token, 'Incomplete hold list');
    } while (token);
  }
  return { day, count: rows.length, rows };
}
