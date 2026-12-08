/**
 * The provider worker's artifacts (plan §3.7, §4.9; PR-35), in the `Workspace` bucket: it reads the canonical render
 * that finalize stored (src/artifacts.ts) and writes, content-addressed, the prepared file of each attempt and the
 * receipts the sandbox simulates. Test mode only, under `test/` (which expires after 90 days): live prepared files
 * and SdI's receipts (FiscalArchive) arrive with the live adapters (PR-43, PR-44), so this store refuses live mode, and
 * the worker's role holds these three test prefixes and nothing else (infra/src/events.ts).
 */
import { createHash } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ArtifactRef, ArtifactStore } from '@openfatture/providers/contract';

export type WorkerArtifactKind = 'prepared' | 'receipts';
/** The worker's prefixes: it reads all three and writes the last two (test mode, plan §4.9). */
export const WORKER_ARTIFACT_PREFIXES = { renders: 'test/renders/', prepared: 'test/prepared/', receipts: 'test/receipts/' } as const;

/** What the worker stores for one company in test mode: the adapter's store (receipts), and the prepared files. */
export interface CompanyArtifacts extends ArtifactStore {
  putPrepared(data: Uint8Array): Promise<ArtifactRef>;
}
export interface WorkerArtifacts {
  /** The canonical render of a finalized invoice, by the key finalize stored (`test/renders/<company>/…`). */
  canonical(company: string, key: string): Promise<Uint8Array>;
  company(scope: { readonly company: string; readonly mode: 'test' | 'live' }): CompanyArtifacts;
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const COMPANY = /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/;
const objectKey = (kind: WorkerArtifactKind, company: string, digest: string) => `${WORKER_ARTIFACT_PREFIXES[kind]}${company}/${digest}.xml`;
/** A key the worker may read for this company: one of its three prefixes, the company's folder, a content address. */
function ownKey(company: string, key: string): boolean {
  return Object.values(WORKER_ARTIFACT_PREFIXES).some(prefix => new RegExp(`^${prefix}${company}/[0-9a-f]{64}\\.xml$`).test(key));
}
function testCompany(scope: { readonly company: string; readonly mode: 'test' | 'live' }): string {
  if (scope.mode !== 'test') throw new RangeError('Live artifacts arrive with the live adapters (PR-43, PR-44)');
  if (!COMPANY.test(scope.company)) throw new RangeError('Invalid company');
  return scope.company;
}

/** Workspace (`WORKSPACE_BUCKET`), written with the bucket's default encryption (the DataKey) and a checksum. */
export function s3WorkerArtifacts(bucket: string, client = new S3Client({})): WorkerArtifacts {
  const get = async (company: string, key: string) => {
    if (!ownKey(company, key)) throw new RangeError('Not an artifact of this company');
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return new Uint8Array(await object.Body!.transformToByteArray());
  };
  const put = async (kind: WorkerArtifactKind, company: string, data: Uint8Array, contentType: string): Promise<ArtifactRef> => {
    const digest = sha256(data);
    const key = objectKey(kind, company, digest);
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, ContentType: contentType, ChecksumSHA256: Buffer.from(digest, 'hex').toString('base64') }));
    return { key, sha256: digest, bytes: data.byteLength, content_type: contentType };
  };
  return {
    canonical: get,
    company(scope) {
      const company = testCompany(scope);
      return { put: (data, contentType) => put('receipts', company, data, contentType), putPrepared: data => put('prepared', company, data, 'application/xml'), get: ref => get(company, ref.key) };
    },
  };
}

/** In memory, for tests and local runs: the canonical renders come from the API's own store. */
export function memoryWorkerArtifacts(renders: { read(key: string): Promise<string | undefined> }): WorkerArtifacts & { readonly objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const put = async (kind: WorkerArtifactKind, company: string, data: Uint8Array, contentType: string): Promise<ArtifactRef> => {
    const digest = sha256(data);
    const key = objectKey(kind, company, digest);
    objects.set(key, data.slice());
    return { key, sha256: digest, bytes: data.byteLength, content_type: contentType };
  };
  const get = async (company: string, key: string) => {
    if (!ownKey(company, key)) throw new RangeError('Not an artifact of this company');
    const stored = objects.get(key) ?? (key.startsWith(WORKER_ARTIFACT_PREFIXES.renders) ? await renders.read(key).then(text => text === undefined ? undefined : new TextEncoder().encode(text)) : undefined);
    if (!stored) throw new RangeError(`No artifact ${key}`);
    return stored.slice();
  };
  return {
    objects, canonical: get,
    company(scope) {
      const company = testCompany(scope);
      return { put: (data, contentType) => put('receipts', company, data, contentType), putPrepared: data => put('prepared', company, data, 'application/xml'), get: ref => get(company, ref.key) };
    },
  };
}
