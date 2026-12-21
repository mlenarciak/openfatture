/** A temporary, private inbox. The API can issue upload forms and check sizes, never fetch a document. */
import { createHmac } from 'node:crypto';
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { type Credentials, WORKSPACE_CLIENT_CONFIG } from './artifacts.js';

export const UPLOAD_LIFETIME = 10 * 60_000;
export const REVIEW_LIFETIME = 24 * 60 * 60_000;
export const slotSchema = z.enum(['front', 'back', 'certificate']);
export const verificationId = z.string().regex(/^vfy_[0-9A-HJKMNP-TV-Z]{26}$/);
export const fileSchema = z.strictObject({
  slot: slotSchema, content_type: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  bytes: z.int().min(1).max(5 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const formSchema = z.object({
  slot: slotSchema, url: z.url(), fields: z.record(z.string(), z.string()),
});
export type ReviewFile = z.infer<typeof fileSchema>;
export type Form = z.infer<typeof formSchema>;
export interface ReviewFiles {
  forms(id: string, files: ReviewFile[], now: Date): Promise<Form[]>;
  complete(id: string, files: ReviewFile[]): Promise<boolean>;
  erase(id: string, files: ReviewFile[]): Promise<void>;
}

export function evidenceKey(id: string, slot: ReviewFile['slot']) {
  return 'proof/' + verificationId.parse(id) + '/' + slotSchema.parse(slot);
}

const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();

/** S3 POST policies sign all non-file fields, including an exact length and SHA-256. No free key prefix,
 * filenames, ACLs, redirects or user metadata. A replay during the short window can only write the same bytes. */
export function uploadForm(bucket: string, region: string, credentials: Credentials, now: Date, id: string, file: ReviewFile): Form {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || !/^[a-z]{2}-[a-z]+-\d+$/.test(region)) throw new Error('Review storage configuration');
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const fields: Record<string, string> = {
    key: evidenceKey(id, file.slot), 'Content-Type': file.content_type, 'Content-Disposition': 'attachment',
    'Cache-Control': 'private, no-store', 'x-amz-algorithm': 'AWS4-HMAC-SHA256', 'x-amz-date': stamp,
    'x-amz-credential': [credentials.accessKeyId, day, region, 's3', 'aws4_request'].join('/'),
    'x-amz-checksum-algorithm': 'SHA256', 'x-amz-checksum-sha256': Buffer.from(file.sha256, 'hex').toString('base64'),
    'x-amz-server-side-encryption': 'AES256',
    ...(credentials.sessionToken ? { 'x-amz-security-token': credentials.sessionToken } : {}),
  };
  const policy = Buffer.from(JSON.stringify({
    expiration: new Date(now.getTime() + UPLOAD_LIFETIME).toISOString(),
    conditions: [{ bucket }, ...Object.entries(fields).map(([name, value]) => ({ [name]: value })), ['content-length-range', file.bytes, file.bytes]],
  })).toString('base64');
  const signingKey = hmac(hmac(hmac(hmac('AWS4' + credentials.secretAccessKey, day), region), 's3'), 'aws4_request');
  return { slot: file.slot, url: 'https://' + bucket + '.s3.' + region + '.amazonaws.com/',
    fields: { ...fields, policy, 'x-amz-signature': hmac(signingKey, policy).toString('hex') } };
}

export function reviewInbox(bucket: string, client = new S3Client(WORKSPACE_CLIENT_CONFIG)): ReviewFiles {
  return {
    async forms(id, files, now) {
      const [credentials, region] = await Promise.all([client.config.credentials(), client.config.region()]);
      return files.map(file => uploadForm(bucket, region, credentials, now, id, file));
    },
    async complete(id, files) {
      const reply = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'proof/' + verificationId.parse(id) + '/', MaxKeys: 4 }));
      return !reply.IsTruncated && reply.Contents?.length === files.length &&
        files.every(file => reply.Contents?.some(obj => obj.Key === evidenceKey(id, file.slot) && obj.Size === file.bytes));
    },
    async erase(id, files) {
      await Promise.all(files.map(file => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: evidenceKey(id, file.slot) }))));
    },
  };
}
