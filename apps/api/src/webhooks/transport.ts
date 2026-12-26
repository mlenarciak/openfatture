import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Webhook } from 'standardwebhooks';
import type { DeliveryResult, PublicEvent } from '../repo/webhooks.js';

export type Resolve = (hostname: string) => Promise<readonly string[]>;
const resolve: Resolve = async name => (await lookup(name, { all: true, verbatim: true })).map(row => row.address);
class Unsafe extends Error {}
type Response = { result: DeliveryResult; status_code: number | null };
export type Pinned = { host: string; address: string; path: string };
export type Envelope = { body: string; headers: Record<string, string> };
export type Post = (target: Pinned, payload: Envelope, signal: AbortSignal) => Promise<number>;

export function publicAddress(raw: string): string {
  if (!isIP(raw) || raw.includes('%')) throw new Unsafe();
  const address = ipaddr.process(raw);
  if (address.range() !== 'unicast') throw new Unsafe();
  // Accept only allocated global IPv6 unicast space. In particular, never accept a translated / embedded destination.
  if (address.kind() === 'ipv6' && (address.toByteArray()[0]! & 0xe0) !== 0x20) throw new Unsafe();
  return address.toString();
}

/** Require a DNS hostname and a public HTTPS path. No URL secrets, redirects, alternate ports or environment proxy. */
export async function pin(raw: string, resolveAll: Resolve = resolve, signal: AbortSignal = AbortSignal.timeout(2000)): Promise<Pinned> {
  if (raw.length > 512 || /[\\\s?#\u0000-\u001f\u007f]/.test(raw) || !/^https:\/\/[^/@:]+(?::443)?(?:\/|$)/i.test(raw)) throw new Unsafe();
  const url = new URL(raw);
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) || host.length > 253 ||
      !host.includes('.') || !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
      /\.(?:local|localhost|internal|localdomain|home|lan|arpa|onion|invalid)$/.test(host)) throw new Unsafe();
  signal.throwIfAborted();
  const addresses = await new Promise<readonly string[]>((accept, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    resolveAll(host).then(accept, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  const all = addresses.map(publicAddress);
  if (!all.length) throw new Unsafe();
  return { host, address: all.find(value => isIP(value) === 4) ?? all[0]!, path: url.pathname };
}

/** The TCP destination is the already validated address. Host and TLS verification use the original DNS name.
 * A fresh, direct connection per attempt. Nothing follows Location and no receiver body or header is persisted. */
export const post: Post = ({ host, address, path }, { body, headers }, signal) => new Promise((accept, reject) => {
  const req = request({
    hostname: address, port: 443, servername: host, path, method: 'POST', agent: false, signal,
    minVersion: 'TLSv1.2', rejectUnauthorized: true, maxHeaderSize: 16_384,
    headers: { ...headers, Host: host, 'Content-Length': Buffer.byteLength(body), Connection: 'close' },
  }, res => { accept(res.statusCode ?? 0); res.destroy(); });
  req.on('error', reject);
  req.on('upgrade', (_res, socket) => { socket.destroy(); reject(new Error('Upgrade refused')); });
  req.end(body);
});

export function envelope(data: PublicEvent, id: string, secrets: readonly string[], at: Date): Envelope {
  const body = JSON.stringify(data);
  return { body, headers: {
    'content-type': 'application/json', 'user-agent': 'OpenFatture-Webhooks/1',
    'webhook-id': data.id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
    'webhook-signature': secrets.map(secret => new Webhook(secret).sign(data.id, at, body)).join(' '),
    'openfatture-delivery': id,
  } };
}

export async function deliver(url: string, payload: Envelope, options: { resolve?: Resolve; post?: Post; timeoutMs?: number } = {}): Promise<Response> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 6000);
  try {
    const pinned = await pin(url, options.resolve, signal);
    const status = await (options.post ?? post)(pinned, payload, signal);
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error('Invalid response');
    return { result: status >= 200 && status < 300 ? 'ok' : 'http_error', status_code: status };
  } catch (error) {
    return { result: signal.aborted ? 'timeout' : error instanceof Unsafe ? 'unsafe_url' : 'network', status_code: null };
  }
}
