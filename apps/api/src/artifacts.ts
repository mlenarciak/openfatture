/**
 * Artifacts in the `Workspace` bucket (plan §3.7 FISC-05, §4.9; PR-11): the canonical render of a finalized invoice,
 * content-addressed (`renders/<company>/<sha256>.xml`, test mode under `test/`), written with the bucket's default
 * encryption (the DataKey). The worker can draw a PDF from the exact stored XML. Hosted downloads are private
 * five-minute attachments (SEC-04). Access is scoped to the XML render and PDF download prefixes
 * (infra/src/application-stack.ts). The bucket's lifecycle (infra/src/data-stack.ts) expires `test/` after 90 days and
 * `renders/` after 400: the download checks the object first (`exists`).
 *
 * The presigned URL is signed here (AWS Signature Version 4, query-string authentication) with the role's
 * credentials, so the API needs no presigner package: the SdI gateway image hashes the root lockfile, and a new
 * dependency would move that owner-gated asset for no reason.
 */
import { createHash, createHmac } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface StoredArtifact { readonly key: string; readonly sha256: string; readonly bytes: number }
export interface ArtifactStore {
  /** Exact received file or MT from the fiscal archive, including non-UTF8 input. */
  readIncoming?(key: string): Promise<Buffer | undefined>;
  /** Binary evidence is kept separately from generated renders and cannot be passed to the PDF service. */
  putEvidence?(input: EvidenceAddress, bytes: Buffer): Promise<void>;
  readEvidence?(input: EvidenceAddress): Promise<Buffer | undefined>;
  /** Stores a canonical render under its content address and returns where. */
  putRender(input: { company: string; livemode: boolean; xml: string }): Promise<StoredArtifact>;
  /** A URL that downloads the object as `fileName`, valid for `expiresIn` seconds; `undefined` when the store serves no URLs (memory). */
  downloadUrl(key: string, fileName: string, expiresIn: number): Promise<string | undefined>;
  /** Stores an on-demand PDF for a hosted download. Local callers send the bytes directly. */
  putPdf?(input: { company: string; livemode: boolean; bytes: Buffer }): Promise<StoredArtifact>;
  /** Read an XML render for internal processing, or for a local XML download. */
  read(key: string): Promise<string | undefined>;
  /** Whether the object is still kept (the bucket's lifecycle expires renders). */
  exists(key: string): Promise<boolean>;
}

/** Read access only. Older self-hosted archives may serve links only. */
export type FiscalArchive = Pick<ArtifactStore, 'downloadUrl' | 'exists'> & Partial<Pick<ArtifactStore, 'read' | 'readIncoming'>>;

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
/** Days the bucket keeps a render (infra/src/data-stack.ts `WORKSPACE_EXPIRY_DAYS`, asserted equal in infra/test/storage.test.ts). */
export const RENDER_RETENTION_DAYS = { live: 400, test: 90 } as const;
/** When the bucket's lifecycle may have removed a render put at `created` (S3 counts days from the object's creation). */
export const retainedUntil = (key: string, created: string) => new Date(Date.parse(created) + RENDER_RETENTION_DAYS[key.startsWith('test/') ? 'test' : 'live'] * 86_400_000);
/** `renders/` live, `test/renders/` test (plan §4.9: every test-mode artifact under `test/`). */
export const renderKey = (company: string, livemode: boolean, digest: string) => {
  if (!/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company) || !/^[0-9a-f]{64}$/.test(digest)) throw new RangeError('Invalid artifact key component');
  return `${livemode ? '' : 'test/'}renders/${company}/${digest}.xml`;
};

export interface EvidenceAddress { company: string; livemode: boolean; sha256: string }
export const evidenceKey = ({ company, livemode, sha256: digest }: EvidenceAddress) =>
  renderKey(company, livemode, digest).replace('renders/', 'renders/evidence/').replace(/\.xml$/, '.bin');
export const MAX_EVIDENCE_BYTES = 4 * 1024 * 1024;
function validEvidence(input: EvidenceAddress, bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_EVIDENCE_BYTES || sha256(bytes) !== input.sha256) throw new RangeError('Unexpected evidence bytes');
}

/** PDFs have their own namespace. A link can never hand out the canonical XML. */
export const pdfKey = (company: string, livemode: boolean, digest: string) => {
  if (!/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company) || !/^[0-9a-f]{64}$/.test(digest)) throw new RangeError('Invalid PDF key component');
  return `${livemode ? '' : 'test/'}downloads/pdf/${company}/${digest}.pdf`;
};

/** An artifact store in memory: no URLs, the API serves the bytes itself. */
export class MemoryArtifacts implements ArtifactStore {
  readonly objects = new Map<string, string>();
  readonly evidence = new Map<string, Buffer>();
  async putEvidence(input: EvidenceAddress, bytes: Buffer) {
    validEvidence(input, bytes);
    const key = evidenceKey(input);
    if (!this.evidence.has(key)) this.evidence.set(key, Buffer.from(bytes));
    validEvidence(input, this.evidence.get(key)!);
  }
  async readEvidence(input: EvidenceAddress) {
    const bytes = this.evidence.get(evidenceKey(input));
    return bytes && Buffer.from(bytes);
  }
  async putRender(input: { company: string; livemode: boolean; xml: string }) {
    const digest = sha256(input.xml);
    const key = renderKey(input.company, input.livemode, digest);
    this.objects.set(key, input.xml);
    return { key, sha256: digest, bytes: Buffer.byteLength(input.xml) };
  }
  async downloadUrl() { return undefined; }
  async read(key: string) { return this.objects.get(key); }
  async exists(key: string) { return this.objects.has(key) || this.evidence.has(key); }
}

/** RFC 3986 encoding, as SigV4 requires (`/` kept in the path). */
const encode = (text: string, keepSlash = false) => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(keepSlash ? /%2F/g : /$^/, '/');
const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest();

export interface Credentials { readonly accessKeyId: string; readonly secretAccessKey: string; readonly sessionToken?: string }
/**
 * A presigned GET of an S3 object (SigV4 query-string authentication, `UNSIGNED-PAYLOAD`, host the only signed
 * header), on the bucket's virtual-hosted endpoint. `query` adds response overrides (`response-content-disposition`).
 */
export function presignGet(input: { bucket: string; key: string; region: string; credentials: Credentials; now: Date; expiresIn: number; query?: Readonly<Record<string, string>>; host?: string }): string {
  const { bucket, key, region, credentials, now, expiresIn } = input;
  const host = input.host ?? `${bucket}.s3.${region}.amazonaws.com`;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = stamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${credentials.accessKeyId}/${scope}`, 'X-Amz-Date': stamp, 'X-Amz-Expires': String(expiresIn),
    ...(credentials.sessionToken ? { 'X-Amz-Security-Token': credentials.sessionToken } : {}), 'X-Amz-SignedHeaders': 'host', ...input.query,
  };
  const query = Object.keys(params).sort().map(name => `${encode(name)}=${encode(params[name]!)}`).join('&');
  const path = `/${encode(key, true)}`;
  const request = ['GET', path, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(request)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), 's3'), 'aws4_request');
  return `https://${host}${path}?${query}&X-Amz-Signature=${hmac(signingKey, toSign).toString('hex')}`;
}

/**
 * Short timeouts that throw (the SDK only logs a stalled request without `throwOnRequestTimeout`), so a hung S3 call
 * answers a retryable 503 well inside the API's 29 seconds instead of a gateway 504.
 */
export const WORKSPACE_CLIENT_CONFIG = { maxAttempts: 3, requestHandler: { connectionTimeout: 1000, requestTimeout: 3000, throwOnRequestTimeout: true } } as const;
/** The hosted store: the `Workspace` bucket (`WORKSPACE_BUCKET`). */
export function s3Artifacts(bucket: string, client = new S3Client(WORKSPACE_CLIENT_CONFIG), now: () => Date = () => new Date()): ArtifactStore {
  return {
    async putEvidence(input, bytes) {
      validEvidence(input, bytes);
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: evidenceKey(input), Body: bytes, IfNoneMatch: '*',
          ContentType: 'application/octet-stream', ContentDisposition: 'attachment', CacheControl: 'private, no-store',
          ChecksumSHA256: Buffer.from(input.sha256, 'hex').toString('base64') }));
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw error;
        // A retry can reuse a retained object only if the existing bytes match in full.
        const existing = await this.readEvidence!(input);
        if (!existing) throw error;
        validEvidence(input, existing);
      }
    },
    async readEvidence(input) {
      try {
        const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: evidenceKey(input) }));
        if (!Body || !ContentLength || ContentLength > MAX_EVIDENCE_BYTES) {
          if (Body && 'destroy' in Body) Body.destroy();
          return undefined;
        }
        const bytes = Buffer.from(await Body.transformToByteArray());
        if (ContentLength !== bytes.length) throw new Error('Incomplete file');
        return bytes;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 403 || status === 404) return undefined;
        throw error;
      }
    },
    async putRender(input) {
      const digest = sha256(input.xml);
      const key = renderKey(input.company, input.livemode, digest);
      // The bucket encrypts with the DataKey by default (PR-11); the checksum makes S3 refuse a body changed in transit.
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: input.xml, ContentType: 'application/xml; charset=utf-8', ChecksumSHA256: Buffer.from(digest, 'hex').toString('base64') }));
      return { key, sha256: digest, bytes: Buffer.byteLength(input.xml) };
    },
    async downloadUrl(key, fileName, expiresIn) {
      const [credentials, region] = await Promise.all([client.config.credentials(), client.config.region()]);
      return presignGet({
        bucket, key, region, credentials, now: now(), expiresIn,
        // An attachment of no displayable type, kept out of every cache: the file holds the customer's personal data (SEC-04).
        query: { 'response-content-disposition': `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`, 'response-content-type': 'application/octet-stream', 'response-cache-control': 'private, no-store' },
      });
    },
    async putPdf({ company, livemode, bytes }) {
      const digest = sha256(bytes);
      const key = pdfKey(company, livemode, digest);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/pdf',
        ContentDisposition: 'attachment', CacheControl: 'private, no-store', ChecksumSHA256: Buffer.from(digest, 'hex').toString('base64') }));
      return { key, sha256: digest, bytes: bytes.length };
    },
    async readIncoming(key) {
      if (!/^sdi\/(?:received|metadata)\/cmp_[0-9A-HJKMNP-TV-Z]{26}\/[a-f0-9]{64}\.xml$/.test(key)) throw new RangeError('Invalid receipt source');
      try {
        const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const max = (key.startsWith('sdi/metadata/') ? 1 : 5) * 1024 * 1024;
        if (!Body || !ContentLength || ContentLength > max) {
          if (Body && 'destroy' in Body) Body.destroy();
          return undefined;
        }
        const bytes = Buffer.from(await Body.transformToByteArray());
        if (ContentLength !== bytes.length) throw new Error('Incomplete file');
        return bytes;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 403 || status === 404) return undefined;
        throw error;
      }
    },
    async read(key) {
      // Only server-built company-scoped XML keys. No arbitrary object paths, even from a stored record.
      if (!/^(?:(?:test\/)?renders|sdi\/(?:issued|rejected))\/cmp_[0-9A-HJKMNP-TV-Z]{26}\/[a-f0-9]{64}\.xml$/.test(key)) throw new RangeError('Invalid PDF source');
      const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!Body || !ContentLength || ContentLength > 5 * 1024 * 1024) {
        if (Body && 'destroy' in Body) Body.destroy();
        throw new Error('Invalid XML source length');
      }
      const bytes = await Body.transformToByteArray();
      if (bytes.length !== ContentLength) throw new Error('Incomplete XML source');
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (error) {
        // Without s3:ListBucket (the role has none), S3 answers a missing key with 403 rather than 404.
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || status === 403) return false;
        throw error;
      }
    },
  };
}

/**
 * The store of a deployment: the `Workspace` bucket when `WORKSPACE_BUCKET` is set, otherwise memory (tests and local
 * development; lost on restart). Hosted, or with a durable ledger (`TABLE_NAME`), the bucket is required: a process's
 * memory would lose the XML of invoices whose records outlive it.
 */
export function artifactsFromEnv(env: NodeJS.ProcessEnv = process.env): ArtifactStore {
  if (env.WORKSPACE_BUCKET) return s3Artifacts(env.WORKSPACE_BUCKET);
  if (env.NODE_ENV === 'production' || env.AWS_LAMBDA_FUNCTION_NAME || env.TABLE_NAME) throw new Error('WORKSPACE_BUCKET is required in production and with TABLE_NAME');
  return new MemoryArtifacts();
}
