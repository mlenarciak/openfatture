import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PeerCertificate } from 'node:tls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SDI_PRODUCTION_URL } from '@openfatture/providers';
import { prepareProductionCall, verifyServer } from '../src/sdi/transport.js';
import { archiveKey, readBytes, storeBytes } from '../src/sdi/storage.js';
import { RICEVI_FILE_ACTION, SOAP_NS, TYPES_NS } from '../src/sdi/soap.js';

const network = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('node:https', async importOriginal => ({ ...await importOriginal<typeof import('node:https')>(), request: network.send }));

function client() {
  const cwd = mkdtempSync(join(tmpdir(), 'openfatture-unit-tls-'));
  const transmitter = '01234567897';
  try {
    execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/OU=Client/CN=SDI-' + transmitter, '-addext', 'basicConstraints=CA:FALSE', '-out', 'cert.pem', '-keyout', 'key.pem'],
      { cwd, stdio: 'pipe' });
    const cert = readFileSync(join(cwd, 'cert.pem'), 'utf8');
    const key = readFileSync(join(cwd, 'key.pem'), 'utf8');
    const pin = new X509Certificate(cert).fingerprint256.toLowerCase().replaceAll(':', '');
    return { env: { SDI_STAGE: 'prod', SDI_DIRECT_ENABLED: 'true', SDI_CLIENT_SHA256: pin, SDI_TRANSMITTER: transmitter },
      secret: JSON.stringify({ cert, key }), fileName: 'IT' + transmitter + '_123AB.xml' };
  } finally { rmSync(cwd, { force: true, recursive: true }); }
}
const body = Buffer.from('<TestOnly/>');
const mockReply = (statusCode: number, complete = true, payload = '<s:Envelope xmlns:s="' + SOAP_NS + '"><s:Body><r:rispostaSdIRiceviFile xmlns:r="' + TYPES_NS +
  '"><IdentificativoSdI>1234</IdentificativoSdI><DataOraRicezione>2026-12-10T12:00:00Z</DataOraRicezione></r:rispostaSdIRiceviFile></s:Body></s:Envelope>') => {
  const request = Object.assign(new EventEmitter(), { end: vi.fn() });
  network.send.mockImplementationOnce((_url, _options, cb) => {
    request.end.mockImplementation(() => {
      const res = Object.assign(new EventEmitter(), { statusCode, headers: { 'content-type': 'text/xml', location: 'https://other.invalid' }, complete, destroy: vi.fn() });
      cb(res);
      res.emit('data', Buffer.from(payload));
      res.emit('end');
    });
    return request;
  });
  return request;
};

describe('SdI production transport without external network access', () => {
  const { env, secret, fileName } = client();
  beforeEach(() => { network.send.mockReset(); });
  it('pins the service and issuer and makes exactly one MTOM request', async () => {
    const req = mockReply(200);
    const submit = prepareProductionCall(env, secret, fileName, body);
    expect(network.send).not.toHaveBeenCalled();
    await expect(submit()).resolves.toMatchObject({ kind: 'response', identificativoSdI: '1234' });
    await expect(submit()).rejects.toThrow('cannot be retried');
    expect(network.send).toHaveBeenCalledTimes(1);
    const [url, options] = network.send.mock.calls[0]!;
    expect(url).toBe(SDI_PRODUCTION_URL);
    expect(options).toMatchObject({ method: 'POST', agent: false, servername: 'servizi.fatturapa.it', minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2', rejectUnauthorized: true, checkServerIdentity: verifyServer });
    expect(JSON.stringify(options.headers)).toContain(RICEVI_FILE_ACTION);
    expect(req.end.mock.calls[0]![0].toString()).toContain('<TestOnly/>');
    const cert = { subjectaltname: 'DNS:servizi.fatturapa.it', issuerCertificate: { fingerprint256: '0'.repeat(64) } } as unknown as PeerCertificate;
    expect(verifyServer(options.servername, cert)).toBeInstanceOf(Error);
    expect(verifyServer('other.invalid', cert)).toBeInstanceOf(Error);
  });

  it.each([[301, true], [503, true], [200, false]] as const)('never follows or retries a %i response (complete %s)', async (status, complete) => {
    mockReply(status, complete);
    const submit = prepareProductionCall(env, secret, fileName, body);
    await expect(submit()).rejects.toThrow();
    await expect(submit()).rejects.toThrow('cannot be retried');
    expect(network.send).toHaveBeenCalledTimes(1);
  });

  it('rejects altered transport settings, client identity and issuer filename before network access', () => {
    for (const patch of [{ SDI_STAGE: 'test' }, { SDI_DIRECT_ENABLED: 'false' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
      { NODE_OPTIONS: '--tls-keylog=example' }, { NODE_USE_ENV_PROXY: '1' }, { SDI_CLIENT_SHA256: 'f'.repeat(64) },
      { SDI_TRANSMITTER: '12345678903' }]) {
      expect(() => prepareProductionCall({ ...env, ...patch }, secret, fileName, body)).toThrow();
    }
    expect(() => prepareProductionCall(env, secret, 'IT12345678903_123AB.xml', body)).toThrow();
    expect(network.send).not.toHaveBeenCalled();
  });
});

describe('immutable fiscal artifacts', () => {
  const sha256 = createHash('sha256').update(body).digest('hex');
  const checksum = Buffer.from(sha256, 'hex').toString('base64');
  const key = archiveKey('issued', 'cmp_' + 'A'.repeat(26), sha256);
  const ref = { sha256, bytes: body.length, key, content_type: 'application/xml' };
  it('checks size, content address, checksum and per-object retention on writes', async () => {
    const send = vi.fn().mockResolvedValue({});
    await expect(storeBytes({ send }, 'bucket', ref, Buffer.from('altered'), 11)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await storeBytes({ send }, 'bucket', ref, body, 11);
    const data = send.mock.calls[0]![0].input;
    expect(data).toMatchObject({ Key: key, IfNoneMatch: '*', ChecksumSHA256: checksum, ObjectLockMode: 'GOVERNANCE' });
    expect(data.ObjectLockRetainUntilDate.getUTCFullYear()).toBe(new Date().getUTCFullYear() + 11);
    expect(() => archiveKey('issued', 'wrong', sha256)).toThrow();
  });
  it('accepts existing identical retained evidence, and fails closed on a different checksum, length or missing lock', async () => {
    const found = { ContentLength: body.length, ChecksumSHA256: checksum, ObjectLockMode: 'GOVERNANCE', ObjectLockRetainUntilDate: new Date('2099-01-01') };
    for (const patch of [{}, { ContentLength: 2 }, { ChecksumSHA256: '' }, { ObjectLockMode: 'COMPLIANCE' }, { ObjectLockRetainUntilDate: new Date(0) }]) {
      const send = vi.fn().mockRejectedValueOnce({ name: 'PreconditionFailed' }).mockResolvedValueOnce({ ...found, ...patch });
      const attempt = storeBytes({ send }, 'bucket', ref, body, 2);
      if (Object.keys(patch).length) await expect(attempt).rejects.toThrow('conflict');
      else await expect(attempt).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]![0].input.ChecksumMode).toBe('ENABLED');
    }
  });
  it('stops oversized and truncated reads before downstream processing', async () => {
    const transformToByteArray = vi.fn().mockResolvedValue(body);
    const send = vi.fn().mockResolvedValue({ ContentLength: 500, Body: { transformToByteArray } });
    await expect(readBytes({ send }, 'bucket', key, 100)).rejects.toThrow('length');
    expect(transformToByteArray).not.toHaveBeenCalled();
    await expect(readBytes({ send }, 'bucket', key, 500)).rejects.toThrow('Incomplete');
  });
});
