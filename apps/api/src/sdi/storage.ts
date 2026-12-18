import { createHash } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ArtifactRef } from '@openfatture/providers';
import { COMPANY_ID, type TenantScope } from '../repo/index.js';
import type { Incoming } from '../repo/sdi-direct.js';
import type { ArchiveOutcome } from './reconcile.js';

type Client = Pick<S3Client, 'send'>;
export function archiveKey(kind: 'issued' | 'received' | 'metadata' | 'receipts' | 'rejected', company: string, digest: string) {
  if (!COMPANY_ID.test(company) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid fiscal archive key');
  return 'sdi/' + kind + '/' + company + '/' + digest + '.xml';
}

export async function readBytes(s3: Client, bucket: string, key: string, limit: number) {
  const { Body, ContentLength } = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!Body || !ContentLength || ContentLength > limit) throw new Error('Invalid SdI object length');
  const bytes = Buffer.from(await Body.transformToByteArray());
  if (bytes.length !== ContentLength) throw new Error('Incomplete SdI object');
  return bytes;
}

/** Workspace uses prepared/ (400 days). Only the receipt worker writes retention-locked fiscal evidence. */
export async function storeBytes(s3: Client, bucket: string, ref: ArtifactRef, body: Uint8Array, years?: 2 | 11) {
  const digest = createHash('sha256').update(body).digest();
  if (ref.sha256 !== digest.toString('hex') || ref.bytes !== body.length) throw new Error('SdI object changed');
  const until = new Date();
  until.setUTCFullYear(until.getUTCFullYear() + (years ?? 0));
  const object = { Bucket: bucket, Key: ref.key };
  try {
    await s3.send(new PutObjectCommand({
      ...object, Body: body, IfNoneMatch: '*', ChecksumSHA256: digest.toString('base64'), ContentType: ref.content_type,
      ...(years ? { ObjectLockMode: 'GOVERNANCE', ObjectLockRetainUntilDate: until } : {}),
    }));
  } catch (error) {
    if ((error as { name?: string }).name !== 'PreconditionFailed') throw error;
    const existing = await s3.send(new HeadObjectCommand({ ...object, ChecksumMode: 'ENABLED' }));
    if (existing.ChecksumSHA256 !== digest.toString('base64') || existing.ContentLength !== body.length ||
        (years && (existing.ObjectLockMode !== 'GOVERNANCE' || !existing.ObjectLockRetainUntilDate || existing.ObjectLockRetainUntilDate <= new Date()))) {
      throw new Error('Immutable SdI object conflict');
    }
  }
}

export function productionArchive(s3: Client, workspace: string, inbox: string, fiscal: string) {
  const copy = async (bucket: string, item: ArtifactRef, key: string, years: 2 | 11) => {
    const bytes = await readBytes(s3, bucket, item.key, 5 * 1024 * 1024);
    const ref = { ...item, bytes: bytes.length, key };
    await storeBytes(s3, fiscal, ref, bytes, years);
    return ref;
  };
  const archiveOutcome: ArchiveOutcome = async (file, message) => {
    const company = file.scope.company;
    const rejected = message.type === 'NS';
    const prepared = { key: 'prepared/' + company + '/' + file.sha256 + '.xml', sha256: file.sha256, bytes: 0, content_type: 'application/xml' };
    const [xml] = await Promise.all([
      copy(inbox, message.xml, archiveKey('receipts', company, message.xml.sha256), rejected ? 2 : 11),
      copy(workspace, prepared, archiveKey(rejected ? 'rejected' : 'issued', company, file.sha256), rejected ? 2 : 11),
    ]);
    return { ...message, xml };
  };
  const archiveIncoming = async (scope: TenantScope, delivery: Incoming) => {
    const [file, metadata] = await Promise.all([
      copy(inbox, delivery.file, archiveKey('received', scope.company, delivery.file.sha256), 11),
      copy(inbox, delivery.metadata, archiveKey('metadata', scope.company, delivery.metadata.sha256), 11),
    ]);
    return { file, metadata };
  };
  return { archiveOutcome, archiveIncoming };
}
