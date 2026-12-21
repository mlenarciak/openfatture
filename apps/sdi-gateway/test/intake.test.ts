import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as post } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGateway, createPeerVerifier } from '../src/gateway.js';
import { createHttpServer } from '../src/http.js';
import { MAX_WIRE_BYTES } from '../src/types.js';
import { MemoryInbox, nextPeer, nextPeerPin, peer, request } from './fixtures.js';

const config = { environment: 'prod' as const, providerContext: 'operator', trustedPeerSha256: [nextPeerPin] };
const clock = () => new Date('2027-01-02T03:04:05.019Z');
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const prefix = 'prod/operator/intake/TrasmissioneFatture/';
const verified = { verifiedByIngress: true, certificatePem: nextPeer };
const valid = { ...request('TrasmissioneFatture'), path: '/prod/TrasmissioneFatture', peer: verified };
const unknown = {
  ...valid, headers: { ...valid.headers, cookie: 'hidden', Authorization: 'hidden', 'x-amzn-mtls-clientcert-leaf': 'hidden' },
  body: Buffer.from([255, 0, 1, 23, 128, 233]),
};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('durable authenticated production intake', () => {
  it('persists exact bytes, decoding metadata and an operator hold before returning an empty 202', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await createGateway(store, config, clock, enqueue)(unknown);
    expect(response).toMatchObject({ statusCode: 202, body: '' });
    const [raw, arrival, held] = [...store.objects.keys()];
    expect(raw).toBe(prefix + 'raw/' + sha(unknown.body) + '.bin');
    expect(store.objects.get(raw!)).toEqual(unknown.body);
    const record = store.objects.get(arrival!)!;
    const suffix = '2027-01-02/' + sha(record) + '.json';
    expect(arrival).toBe(prefix + 'arrivals/' + suffix);
    expect(held).toBe(prefix + 'held/' + suffix);
    expect(JSON.parse(record.toString())).toEqual({
      schemaVersion: 1, environment: 'prod', service: 'TrasmissioneFatture', providerContext: 'operator',
      peerSha256: nextPeerPin, receivedAt: clock().toISOString(), wireSha256: sha(unknown.body), size: unknown.body.length,
      headers: valid.headers, duplicateHeader: false,
    });
    expect(JSON.parse(store.objects.get(held!)!.toString())).toEqual({ schemaVersion: 1, arrivalSha256: sha(record), category: 'xml' });
    expect(log.mock.calls).toEqual([[JSON.stringify({ event: 'sdi.prod_fault', category: 'xml', disposition: 'held' })]]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3])('never acknowledges a failed hold write at stage %i, and safely completes the retry', async n => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    store.failOnCall = n;
    const handle = createGateway(store, config, clock, enqueue);
    const failure = await handle(unknown);
    expect(failure.statusCode).toBe(500);
    expect(failure.body).toContain('soap:Server');
    expect(store.objects.size).toBe(n - 1);
    expect((await handle(unknown)).statusCode).toBe(202);
    expect((await handle(unknown)).statusCode).toBe(202);
    expect(store.objects.size).toBe(3);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3, 4])('does not convert a valid delivery storage failure into a hold at stage %i', async n => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    store.failOnCall = n;
    const handle = createGateway(store, config, clock, enqueue);
    expect((await handle(valid)).statusCode).toBe(500);
    expect(enqueue).not.toHaveBeenCalled();
    expect((await handle(valid)).statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledOnce();
    expect([...store.objects.keys()].some(k => k.includes('/held/'))).toBe(false);
  });

  it('keeps individual arrivals for an identical body with a different action and only schedules the valid retry', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const handle = createGateway(store, config, clock, enqueue);
    expect((await handle({ ...valid, headers: { ...valid.headers, soapaction: 'unknown' } })).statusCode).toBe(202);
    expect(enqueue).not.toHaveBeenCalled();
    expect((await handle(valid)).statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(enqueue.mock.calls[0]![0]).toMatch(/^prod\/operator\/TrasmissioneFatture\/RicevutaConsegna\/[a-f0-9]{64}\/manifest\.json$/);
    const keys = [...store.objects.keys()];
    for (const [part, count] of [['raw', 1], ['arrivals', 2], ['held', 1], ['attachments', 1]] as const) {
      expect(keys.filter(k => k.includes('/' + part + '/'))).toHaveLength(count);
    }
  });

  it('does not infer an incoming invoice acknowledgement from captured bytes', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const r = await createGateway(store, config, clock, enqueue)({ ...unknown, path: '/prod/RicezioneFatture' });
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('ER01');
    expect([...store.objects.keys()].some(k => k.includes('/intake/RicezioneFatture/held/'))).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('never stores a request outside the authenticated route, validity or size boundary', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const handle = createGateway(store, config, clock, enqueue);
    for (const change of [{ method: 'PUT' }, { path: '/prod/wrong' }, { path: '/test/TrasmissioneFatture' },
      { peer: undefined }, { peer: { ...verified, certificatePem: peer } }, { peer: { ...verified, verifiedByIngress: false } },
      { body: Buffer.alloc(0) }, { body: Buffer.alloc(MAX_WIRE_BYTES + 1) }]) {
      expect((await handle({ ...unknown, ...change })).statusCode).toBeGreaterThanOrEqual(400);
    }
    const expired = createGateway(store, { ...config, trustedPeerSha256: [nextPeerPin + '@2027-01-01T00:00:00Z'] }, clock, enqueue);
    expect((await expired(unknown)).statusCode).toBe(403);
    expect(store.calls).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('retains the original encoded body without decompressing or dispatching it', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const input = { ...valid, headers: { ...valid.headers, 'Content-Encoding': 'gzip' } };
    expect((await createGateway(store, config, clock, enqueue)(input)).statusCode).toBe(202);
    expect(store.objects.get(prefix + 'raw/' + sha(input.body) + '.bin')).toEqual(input.body);
    expect([...store.objects.values()].some(d => d.includes('"content-encoding":"gzip"'))).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('keeps ambiguous HTTP actions in custody and rejects duplicate peer headers before any write', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const server = createHttpServer(createGateway(store, config, clock, enqueue), {
      environment: 'prod', proxyMode: 'alb', authorizePeer: createPeerVerifier(config, clock),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    const leaf = encodeURIComponent(nextPeer);
    const send = (extra: Record<string, string[]>) => new Promise<number>((resolve, reject) => {
      const headers = { ...valid.headers, 'x-amzn-mtls-clientcert-leaf': leaf, ...extra };
      const req = post({ host: '127.0.0.1', port, path: valid.path, method: 'POST', headers }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      });
      req.on('error', reject);
      req.end(valid.body);
    });
    try {
      expect(await send({ 'x-amzn-mtls-clientcert-leaf': [leaf, leaf] })).toBeGreaterThanOrEqual(400);
      expect(store.calls).toBe(0);
      expect(await send({ soapaction: [valid.headers.soapaction!, 'other'] })).toBe(202);
      expect([...store.objects.values()].some(d => d.includes('"duplicateHeader":true'))).toBe(true);
      expect(enqueue).not.toHaveBeenCalled();
    } finally { server.closeAllConnections(); server.close(); }
  });
});
