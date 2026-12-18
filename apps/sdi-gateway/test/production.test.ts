import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { configFromEnvironment, createGateway, createPeerVerifier } from '../src/gateway.js';
import { S3InboxStore } from '../src/s3-store.js';
import { createHttpServer } from '../src/http.js';
import { MemoryInbox, mtom, nextPeer, nextPeerPin, peer, peerPin, request } from './fixtures.js';
const env = { SDI_PROVIDER_CONTEXT: 'operator', SDI_ENVIRONMENT: 'prod', SDI_PROD_PEER_SHA256: nextPeerPin, SDI_PROXY_MODE: 'alb' };
const config = configFromEnvironment(env);
const clock = () => new Date('2027-01-02T03:04:05Z');
const live = (input = request()) => ({ ...input, path: input.path.replace('/test/', '/prod/'), peer: { verifiedByIngress: true, certificatePem: nextPeer } });

describe('isolated production ingress', () => {
  it('refuses mixed environments, empty pins and a missing handoff queue', () => {
    for (const extra of [{ SDI_ENVIRONMENT: 'live' }, { SDI_ENVIRONMENT: 'test' }, { SDI_PROD_PEER_SHA256: '' }, { SDI_TEST_PEER_SHA256: peerPin }, { SDI_PROXY_MODE: '' }]) {
      expect(() => configFromEnvironment({ ...env, ...extra })).toThrow();
    }
    expect(() => createGateway(new MemoryInbox(), config, clock)).toThrow();
    expect(() => createGateway(new MemoryInbox(), { providerContext: 'operator', trustedPeerSha256: [peerPin] }, clock, vi.fn())).toThrow();
  });
  it('refuses TEST routes and TEST pins even if the ALB verified the chain', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const handle = createGateway(store, config, clock, enqueue);
    expect((await handle({ ...live(), path: '/test/RicezioneFatture' })).statusCode).toBe(404);
    expect((await handle({ ...live(), peer: request().peer })).statusCode).toBe(403);
    expect((await handle({ ...live(), peer: { verifiedByIngress: false, certificatePem: nextPeer } })).statusCode).toBe(403);
    expect(enqueue).not.toHaveBeenCalled();
    expect(store.objects.size).toBe(0);
  });
  it('saves before queueing, queues before ACK, and recovers after a failed handoff', async () => {
    const store = new MemoryInbox();
    const keys: string[] = [];
    const handle = createGateway(store, config, clock, async key => {
      expect(store.objects.has(key)).toBe(true);
      expect(key).toMatch(/^prod\/operator\/RicezioneFatture\/RiceviFatture\/[a-f0-9]{64}\/manifest\.json$/);
      const manifest = JSON.parse(store.objects.get(key)!.toString());
      expect(manifest).toMatchObject({ schemaVersion: 2, environment: 'prod', providerContext: 'operator', receivedAt: clock().toISOString(), peerSha256: nextPeerPin });
      keys.push(key);
      if (keys.length === 1) throw new Error('partial delivery');
    });
    store.failOnCall = 3;
    expect((await handle(live(mtom()))).statusCode).toBe(500);
    expect(keys).toEqual([]);
    const failed = await handle(live(mtom()));
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('ER01');
    expect((await handle(live(mtom({ boundary: 'retry' })))).statusCode).toBe(200);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect([...store.objects.keys()].filter(k => k.includes('/raw/'))).toHaveLength(2);
    expect([...store.objects.keys()].every(k => k.startsWith('prod/operator/'))).toBe(true);
  });
  it('returns 202 only after a notification has been handed off', async () => {
    const enqueue = vi.fn();
    const handle = createGateway(new MemoryInbox(), config, clock, enqueue);
    for (const operation of [0, 1, 2]) expect((await handle(live(request('TrasmissioneFatture', operation)))).statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledTimes(3);
  });
  it('checks the exact production URL and the verified leaf before buffering the body', async () => {
    const store = new MemoryInbox();
    const server = createHttpServer(createGateway(store, config, clock, vi.fn()), { environment: 'prod', proxyMode: 'alb', authorizePeer: createPeerVerifier(config, clock) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const send = async (path: string, cert: string) => {
        const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': request().headers['content-type']!, soapaction: request().headers.soapaction!, 'x-amzn-mtls-clientcert-leaf': encodeURIComponent(cert) }, body: request().body.toString() });
        await r.text();
        return r.status;
      };
      expect(await send('/prod/RicezioneFatture', peer)).toBe(403);
      expect(await send('/prod/RicezioneFatture?wrong=1', nextPeer)).not.toBe(200);
      expect(await send('/test/RicezioneFatture', nextPeer)).not.toBe(200);
      expect(store.objects.size).toBe(0);
      expect(await send('/prod/RicezioneFatture', nextPeer)).toBe(200);
    } finally { server.closeAllConnections(); server.close(); }
  });
  it('scopes a production writer to one prefix and encrypts the immutable write', async () => {
    const send = vi.fn().mockResolvedValue({});
    const writer = new S3InboxStore('bucket', 'cmk', { send }, 'operator');
    const put = (key: string) => writer.putImmutable({ key, data: Buffer.from('ok'), contentType: 'application/octet-stream' });
    for (const path of ['test/operator/manifest.json', 'prod/other/manifest.json', 'prod/operator/../escape']) await expect(put(path)).rejects.toThrow();
    await put('prod/operator/manifest.json');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].input).toMatchObject({ IfNoneMatch: '*', ServerSideEncryption: 'aws:kms', SSEKMSKeyId: 'cmk' });
  });
});
