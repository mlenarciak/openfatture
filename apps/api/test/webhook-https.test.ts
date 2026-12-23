import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it, expect, vi } from 'vitest';
import { Webhook } from 'standardwebhooks';
import { newSecret } from '../src/webhooks/secrets.js';
import { deliver, envelope } from '../src/webhooks/transport.js';
import { ulid } from '../src/v1/context.js';

// Swap only the final TCP destination and trust anchor in this test process. Production code has
// no local-network, alternate-port or insecure TLS mode. The URL and DNS policy run unmodified.
const receiver = vi.hoisted(() => ({ port: 0, ca: Buffer.alloc(0) as Buffer, connections: [] as RequestOptions[] }));
vi.mock('node:https', async importOriginal => {
  const https = await importOriginal<typeof import('node:https')>();
  return { ...https, request: (options: RequestOptions, response: (value: IncomingMessage) => void) => {
    receiver.connections.push(options);
    return https.request({ ...options, hostname: '127.0.0.1', port: receiver.port, ca: receiver.ca }, response);
  } };
});

it('posts exact verifiable bytes over TLS, pins the address, checks the host and never follows Location', async () => {
  const { createServer } = await import('node:https');
  const folder = mkdtempSync(join(tmpdir(), 'openfatture-hook-'));
  const cert = join(folder, 'test.crt');
  const key = join(folder, 'test.key');
  try {
    execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-days', '1', '-subj', '/CN=hooks.example.com', '-addext', 'subjectAltName=DNS:hooks.example.com', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    receiver.ca = readFileSync(cert);
    const secret = newSecret();
    const event = { object: 'event' as const, id: 'evt_' + ulid(), type: 'invoice.created' as const,
      created: new Date().toISOString(), company: 'cmp_' + ulid(), livemode: false, api_version: '2026-12-01' as const,
      data: { id: 'inv_' + ulid(), version: 1 } };
    const pending = envelope(event, 'dlv_' + ulid(), [secret], new Date());
    const bodies: unknown[] = [];
    const server = createServer({ cert: receiver.ca, key: readFileSync(key) }, async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      bodies.push({ body, host: request.headers.host, parsed: new Webhook(secret).verify(body, request.headers as Record<string, string>) });
      if (request.url === '/stall') return;
      if (request.url === '/redirect') response.writeHead(307, { location: 'https://other.example.com/callback' });
      else response.writeHead(204);
      response.end();
    });
    try {
      await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
      receiver.port = (server.address() as AddressInfo).port;
      const resolve = vi.fn(async () => ['93.184.216.34']);
      expect(await deliver('https://hooks.example.com/ok', pending, { resolve })).toEqual({ result: 'ok', status_code: 204 });
      expect(bodies).toEqual([{ body: pending.body, host: 'hooks.example.com', parsed: event }]);
      expect(receiver.connections[0]).toMatchObject({ hostname: '93.184.216.34', servername: 'hooks.example.com', port: 443, agent: false, rejectUnauthorized: true });
      expect(await deliver('https://hooks.example.com/redirect', pending, { resolve })).toEqual({ result: 'http_error', status_code: 307 });
      expect(await deliver('https://hooks.example.com/stall', pending, { resolve, timeoutMs: 200 })).toEqual({ result: 'timeout', status_code: null });
      expect(await deliver('https://wrong.example.com/ok', pending, { resolve })).toEqual({ result: 'network', status_code: null });
      expect(receiver.connections).toHaveLength(4);
      expect(resolve).toHaveBeenCalledTimes(4);
      expect(bodies).toHaveLength(3);
    } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
