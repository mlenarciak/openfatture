import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { configFromEnvironment, createGateway, createPeerVerifier } from '../src/gateway.js';
import { createHttpServer } from '../src/http.js';
import { formatPeerPin, MAX_PEER_PINS, parsePeerPins, splitPeerPinList } from '../src/peer-pins.js';
import { MemoryInbox, nextPeer, nextPeerPin, peer, peerPin, request } from './fixtures.js';

const providerContext = 'synthetic_rotation_channel';
const parse = (value: string) => parsePeerPins(splitPeerPinList(value), 'SDI_TEST_PEER_SHA256');
const asNext = () => ({ ...request(), peer: { certificatePem: nextPeer, verifiedByIngress: true } });
const otherPin = (n: number) => n.toString(16).padStart(2, '0').repeat(32);

describe('peer pin list grammar', () => {
  it('keeps a single bare pin byte-identical in canonical form and normalizes case and byte separators', () => {
    expect(parse(peerPin).map(formatPeerPin).join(',')).toBe(peerPin);
    expect(parse(peerPin.toUpperCase().match(/../g)!.join(':')).map(formatPeerPin)).toEqual([peerPin]);
    expect(splitPeerPinList('')).toEqual([]); expect(splitPeerPinList('   ')).toEqual([]);
    expect(parse(` ${peerPin} , ${nextPeerPin}@2026-12-05T10:24:02Z `).map(formatPeerPin)).toEqual([peerPin, `${nextPeerPin}@2026-12-05T10:24:02Z`]);
    expect(parse(`${peerPin}@2026-12-05T10:24:02Z`)[0]!.notAfter!.toISOString()).toBe('2026-12-05T10:24:02.000Z');
  });
  it(`accepts up to ${MAX_PEER_PINS} fingerprints and rejects a longer list`, () => {
    expect(parse([1, 2, 3, 4].map(otherPin).join(','))).toHaveLength(4);
    expect(() => parse([1, 2, 3, 4, 5].map(otherPin).join(','))).toThrow(/at most 4/);
  });
  it.each([
    ['a trailing comma', `${peerPin},`],
    ['an empty entry', `${peerPin},,${nextPeerPin}`],
    ['a short fingerprint', 'ab'.repeat(31)],
    ['a non-hex fingerprint', 'zz'.repeat(32)],
    ['a prefixed fingerprint', `sha256:${peerPin}`],
    ['an empty notAfter', `${peerPin}@`],
    ['a date-only notAfter', `${peerPin}@2026-12-05`],
    ['a notAfter with milliseconds', `${peerPin}@2026-12-05T10:24:02.000Z`],
    ['a notAfter with an offset', `${peerPin}@2026-12-05T11:24:02+01:00`],
    ['an impossible calendar date', `${peerPin}@2026-02-30T00:00:00Z`],
    ['two notAfter separators', `${peerPin}@2026-12-05T10:24:02Z@2027-01-01T00:00:00Z`],
    ['a repeated fingerprint', `${peerPin}@2026-12-05T10:24:02Z,${peerPin.toUpperCase()}`],
  ])('rejects %s without echoing the configured value', (_, value) => {
    let message = '';
    try { parse(value); } catch (error) { message = (error as Error).message; }
    expect(message).toMatch(/^SDI_TEST_PEER_SHA256 /);
    expect(message).not.toContain(value.slice(0, 16));
  });
});

describe('overlapping peer pins at the receiver', () => {
  it('accepts both the current and the replacement SdI TEST leaf during an overlap, and rejects unknown fingerprints', async () => {
    const store = new MemoryInbox();
    const handle = createGateway(store, { providerContext, trustedPeerSha256: [peerPin, nextPeerPin] });
    expect((await handle(request())).statusCode).toBe(200);
    expect((await handle(asNext())).statusCode).toBe(200);
    const onlyNext = createGateway(store, { providerContext, trustedPeerSha256: [nextPeerPin] }); const before = store.objects.size;
    expect((await onlyNext(request())).statusCode).toBe(403);
    expect((await onlyNext(asNext())).statusCode).toBe(200);
    expect((await createGateway(new MemoryInbox(), { providerContext, trustedPeerSha256: [otherPin(1), otherPin(2)] })(request())).statusCode).toBe(403);
    expect(store.objects.size).toBe(before);
  });
  it('rejects an entry after its notAfter (inclusive bound) while the other pin keeps working', async () => {
    const pins = [`${peerPin}@2030-01-01T00:00:00Z`, nextPeerPin]; const store = new MemoryInbox();
    const at = (instant: string) => createGateway(store, { providerContext, trustedPeerSha256: pins }, () => new Date(instant));
    expect((await at('2030-01-01T00:00:00.000Z')(request())).statusCode).toBe(200); const accepted = store.objects.size;
    const expired = await at('2030-01-01T00:00:00.001Z')(request());
    expect(expired.statusCode).toBe(403); expect(expired.body).toContain('Mutual TLS peer is not authorized'); expect(store.objects.size).toBe(accepted);
    expect((await at('2030-01-01T00:00:01Z')(asNext())).statusCode).toBe(200);
  });
  it('never extends a certificate beyond its own validity with a later notAfter', async () => {
    const handle = createGateway(new MemoryInbox(), { providerContext, trustedPeerSha256: [`${peerPin}@2099-12-31T23:59:59Z`] }, () => new Date('2037-01-01T00:00:00Z'));
    expect((await handle(request())).statusCode).toBe(403);
  });
  it('authorizes both pins at the ALB adapter before reading the body', async () => {
    const config = { providerContext, trustedPeerSha256: [peerPin, nextPeerPin] };
    const server = createHttpServer(createGateway(new MemoryInbox(), config), { proxyMode: 'alb', authorizePeer: createPeerVerifier(config) });
    servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening'); const { port } = server.address() as { port: number };
    for (const certificate of [peer, nextPeer]) expect(await post(port, certificate)).toBe(200);
  });
});

describe('a malformed pin list fails at boot', () => {
  it('throws while the gateway and the verifier are constructed, not on the first request', () => {
    for (const value of [`${peerPin},`, `${peerPin}@soon`, [1, 2, 3, 4, 5].map(otherPin).join(',')]) {
      const config = configFromEnvironment({ SDI_PROVIDER_CONTEXT: providerContext, SDI_TEST_PEER_SHA256: value });
      expect(() => createGateway(new MemoryInbox(), config)).toThrow(/SDI_TEST_PEER_SHA256/);
      expect(() => createPeerVerifier(config)).toThrow(/SDI_TEST_PEER_SHA256/);
    }
  });
  it('keeps an unset or blank list fail-closed at request time (no trust configured)', async () => {
    for (const env of [{}, { SDI_TEST_PEER_SHA256: ' ' }]) {
      const handle = createGateway(new MemoryInbox(), configFromEnvironment({ SDI_PROVIDER_CONTEXT: providerContext, ...env }));
      expect((await handle(request())).statusCode).toBe(503);
    }
  });
  it('exits the receiver process before listening, without printing the configured list', () => {
    const value = `${peerPin}@2026-12-05`;
    // A clean environment: no AWS credentials are inherited, and no AWS call is made before the failure.
    const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/server.ts', import.meta.url))], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH, NODE_ENV: 'test', PORT: '0', AWS_REGION: 'eu-south-1', SDI_PROXY_MODE: 'alb', SDI_PROVIDER_CONTEXT: providerContext, SDI_ARTIFACTS_BUCKET: 'synthetic-inbox.invalid', SDI_KMS_KEY_ID: 'synthetic-key', SDI_TEST_PEER_SHA256: value },
    });
    expect(result.status).not.toBe(0); expect(result.status).not.toBeNull();
    expect(result.stderr).toContain('SDI_TEST_PEER_SHA256 entry 1 must be');
    expect(result.stderr + result.stdout).not.toContain(value);
  }, 40_000);
});

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); });
function post(port: number, certificate: string) {
  const { body, headers } = request();
  return new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/test/RicezioneFatture', method: 'POST', headers: { ...headers, 'content-length': body.length, 'x-amzn-mtls-clientcert-leaf': encodeURIComponent(certificate) } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    req.on('error', reject); req.end(body);
  });
}
