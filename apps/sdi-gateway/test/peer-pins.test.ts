import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest, type Server } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { configFromEnvironment, createGateway, createPeerVerifier, peerPinStatus } from '../src/gateway.js';
import { createHttpServer } from '../src/http.js';
import { formatPeerPin, MAX_PEER_PINS, parsePeerPins, splitPeerPinList, summarizePeerPins } from '../src/peer-pins.js';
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
  it('says which half of an entry is wrong: the fingerprint or the notAfter', () => {
    const fingerprint = 'SDI_TEST_PEER_SHA256 entry 2: the fingerprint must be 64 hex digits (the SHA-256 of the DER certificate, optional \':\' separators)';
    const notAfter = 'SDI_TEST_PEER_SHA256 entry 2: notAfter must be YYYY-MM-DDTHH:MM:SSZ (UTC, whole seconds, no milliseconds or offset)';
    for (const entry of ['ab'.repeat(31), `sha256:${nextPeerPin}`, `${'zz'.repeat(32)}@2029-11-27T03:34:47Z`]) expect(() => parse(`${peerPin},${entry}`)).toThrow(fingerprint);
    // The likeliest slip: copying sdi:certificates' validUntil with its milliseconds.
    for (const entry of [`${nextPeerPin}@2029-11-27T03:34:47.000Z`, `${nextPeerPin}@2029-11-27`, `${nextPeerPin}@2029-11-27T04:34:47+01:00`, `${nextPeerPin}@`]) expect(() => parse(`${peerPin},${entry}`)).toThrow(notAfter);
  });
});

describe('pin list status at boot', () => {
  const pins = [`${peerPin}@2026-12-05T10:24:02Z`, `${nextPeerPin}@2029-11-27T03:34:47Z`];
  it('summarizes active entries, expired positions and the active notAfter range without any fingerprint', () => {
    expect(summarizePeerPins(parse(pins.join(',')), Date.parse('2026-12-01T00:00:00Z'))).toEqual({ entries: 2, active: 2, expiredEntries: [], earliestNotAfter: '2026-12-05T10:24:02Z', latestNotAfter: '2029-11-27T03:34:47Z' });
    expect(summarizePeerPins(parse(pins.join(',')), Date.parse('2026-12-05T10:24:03Z'))).toEqual({ entries: 2, active: 1, expiredEntries: [1], earliestNotAfter: '2029-11-27T03:34:47Z', latestNotAfter: '2029-11-27T03:34:47Z' });
    expect(summarizePeerPins(parse(peerPin), 0)).toEqual({ entries: 1, active: 1, expiredEntries: [] });
  });
  it('is info for a healthy list, warn for an expired entry, and error when no entry can authorize a peer', () => {
    const at = (value: string, instant: string) => peerPinStatus({ providerContext, trustedPeerSha256: splitPeerPinList(value) }, new Date(instant));
    expect(at(pins.join(','), '2026-12-01T00:00:00Z')).toMatchObject({ level: 'info', event: 'sdi.peer_pins', active: 2 });
    expect(at(pins.join(','), '2026-12-06T00:00:00Z')).toMatchObject({ level: 'warn', active: 1, expiredEntries: [1], message: 'SDI_TEST_PEER_SHA256: 1 of 2 entries active; entry 1 is past its notAfter and no longer authorizes its certificate' });
    // A year typo in the replacement: both entries are past their notAfter once the old pin expires.
    const typo = at(`${pins[0]},${nextPeerPin}@2025-11-27T03:34:47Z`, '2026-12-06T00:00:00Z');
    expect(typo).toMatchObject({ level: 'error', active: 0, expiredEntries: [1, 2] });
    expect(typo.message).toBe('SDI_TEST_PEER_SHA256 has no active entry: every TEST delivery is refused with 403; entries 1, 2 are past their notAfter and no longer authorize their certificates');
    expect(at('', '2026-12-01T00:00:00Z')).toMatchObject({ level: 'error', entries: 0 });
    for (const status of [typo, at(pins.join(','), '2026-12-06T00:00:00Z')]) for (const pin of [peerPin, nextPeerPin]) expect(JSON.stringify(status)).not.toContain(pin.slice(0, 16));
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
    const result = spawnSync(process.execPath, ['--import', 'tsx', entry('server.ts')], { cwd: packageRoot, encoding: 'utf8', timeout: 30_000, env: receiverEnv(value) });
    expect(result.status).not.toBe(0); expect(result.status).not.toBeNull();
    expect(result.stderr).toContain('SDI_TEST_PEER_SHA256 entry 1: notAfter must be YYYY-MM-DDTHH:MM:SSZ');
    expect(result.stderr + result.stdout).not.toContain(value);
  }, 40_000);
  it('fails the Lambda adapter at init, not at the first request, without printing the configured list', () => {
    const value = `${peerPin},`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', entry('lambda.ts')], { cwd: packageRoot, encoding: 'utf8', timeout: 30_000, env: receiverEnv(value) });
    expect(result.status).not.toBe(0); expect(result.status).not.toBeNull();
    expect(result.stderr).toContain('SDI_TEST_PEER_SHA256 entry 2: the fingerprint must be 64 hex digits');
    expect(result.stderr + result.stdout).not.toContain(peerPin);
  }, 40_000);
});

describe('a list with no active entry boots, stays healthy and logs an error (no fingerprint)', () => {
  const expiredOnly = `${peerPin}@2020-01-01T00:00:00Z`;
  it('in the Fargate receiver, before it listens', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', entry('server.ts')], { cwd: packageRoot, env: receiverEnv(expiredOnly), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const line = await firstLine(child.stderr!, /"event":"sdi.peer_pins"/);
      expect(JSON.parse(line)).toMatchObject({ level: 'error', entries: 1, active: 0, expiredEntries: [1] });
      expect(line).not.toContain(peerPin);
    } finally { child.kill(); }
  }, 40_000);
  it('in the Lambda adapter, which still answers its health check', () => {
    const script = `const { handler } = await import(${JSON.stringify(pathToFileURL(entry('lambda.ts')).href)}); const response = await handler({ rawPath: '/health', headers: {}, requestContext: { http: { method: 'GET' } } }); console.log(JSON.stringify({ health: response.statusCode }));`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], { cwd: packageRoot, encoding: 'utf8', timeout: 30_000, env: receiverEnv(expiredOnly) });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toEqual({ health: 200 });
    const status = JSON.parse(result.stderr.split('\n').find(line => line.includes('"event":"sdi.peer_pins"'))!);
    expect(status).toMatchObject({ level: 'error', active: 0, expiredEntries: [1] });
    expect(result.stderr + result.stdout).not.toContain(peerPin);
  }, 40_000);
});

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const entry = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));
/** A clean receiver environment: no AWS credentials are inherited, and no AWS call is made at boot. */
function receiverEnv(pins: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, NODE_ENV: 'test', PORT: '0', AWS_REGION: 'eu-south-1', SDI_PROXY_MODE: 'alb', SDI_PROVIDER_CONTEXT: providerContext, SDI_ARTIFACTS_BUCKET: 'synthetic-inbox.invalid', SDI_KMS_KEY_ID: 'synthetic-key', SDI_TEST_PEER_SHA256: pins };
}
function firstLine(stream: NodeJS.ReadableStream, pattern: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffered = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => { buffered += chunk; const line = buffered.split('\n').find(candidate => pattern.test(candidate)); if (line) resolve(line); });
    stream.on('end', () => reject(new Error(`no line matching ${pattern} before the stream ended: ${buffered}`)));
  });
}

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); });
function post(port: number, certificate: string) {
  const { body, headers } = request();
  return new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/test/RicezioneFatture', method: 'POST', headers: { ...headers, 'content-length': body.length, 'x-amzn-mtls-clientcert-leaf': encodeURIComponent(certificate) } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    req.on('error', reject); req.end(body);
  });
}
