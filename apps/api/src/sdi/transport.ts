import { createPrivateKey, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { checkServerIdentity, connect, rootCertificates, type PeerCertificate } from 'node:tls';
import { assertEnvironment, SDI_PRODUCTION_URL } from '@openfatture/providers';
import { buildRiceviFile, MAX_RESPONSE_BYTES, parseRiceviFileResponse, type RiceviFileResult } from './soap.js';

// Public issuer fingerprint from the production kit. The endpoint renews its leaf independently.
const SDI_ISSUER = '6542d176bed50f193c0ce297ae44ecd8a0a86bec2ede682769344059b4e78530';
const host = new URL(SDI_PRODUCTION_URL).hostname;
const digest = (fingerprint: string) => fingerprint.replaceAll(':', '').toLowerCase();
export function verifyServer(name: string, certificate: PeerCertificate): Error | undefined {
  const identity = checkServerIdentity(name, certificate);
  if (identity) return identity;
  const issuer = (certificate as PeerCertificate & { issuerCertificate?: PeerCertificate }).issuerCertificate;
  if (name !== host || !issuer?.fingerprint256 || digest(issuer.fingerprint256) !== SDI_ISSUER) return new Error('Unrecognized SdI production issuer');
}
export function checkClient(secret: string, transmitter: string, pin: string, now = new Date()) {
  const { cert, key } = JSON.parse(secret) as { cert: string; key: string };
  const leaf = new X509Certificate(cert);
  if (typeof cert !== 'string' || typeof key !== 'string' || !/^\d{11}$/.test(transmitter) ||
      !/^[a-f0-9]{64}$/.test(pin) || digest(leaf.fingerprint256) !== pin || leaf.ca ||
      !leaf.subject.split('\n').includes('CN=SDI-' + transmitter) || !leaf.subject.split('\n').includes('OU=Client') ||
      Date.parse(leaf.validFrom) > now.getTime() || Date.parse(leaf.validTo) <= now.getTime() ||
      !leaf.checkPrivateKey(createPrivateKey(key))) throw new Error('Invalid production client identity');
  return { cert, key };
}

function productionClient(env: NodeJS.ProcessEnv, secret: string) {
  if (env.SDI_STAGE !== 'prod' || env.SDI_DIRECT_ENABLED !== 'true' || env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined ||
      env.NODE_USE_ENV_PROXY || env.SSLKEYLOGFILE || /(?:tls-keylog|use-env-proxy|openssl-config)/i.test(env.NODE_OPTIONS ?? '')) throw new Error('Invalid production transport settings');
  assertEnvironment({ stage: 'prod', mode: 'live', host: SDI_PRODUCTION_URL, flags: { sdi_direct: true } });
  const transmitter = env.SDI_TRANSMITTER ?? '';
  return {
    ...checkClient(secret, transmitter, env.SDI_CLIENT_SHA256 ?? ''), servername: host, ca: [...rootCertificates],
    minVersion: 'TLSv1.2' as const, maxVersion: 'TLSv1.2' as const, rejectUnauthorized: true, checkServerIdentity: verifyServer,
  };
}

/** A readiness check can only complete the TLS handshake and close. No request or application bytes. */
export async function checkProductionTls(env: NodeJS.ProcessEnv, secret: string) {
  const client = productionClient(env, secret);
  return new Promise<{ ok: true; tls: 'TLSv1.2' }>((resolve, reject) => {
    const socket = connect({ ...client, host, port: 443 });
    const timer = setTimeout(() => socket.destroy(new Error('SdI TLS timeout')), 10_000);
    socket.once('secureConnect', () => {
      if (socket.authorized && socket.getProtocol() === 'TLSv1.2') resolve({ ok: true, tls: 'TLSv1.2' });
      else reject(new Error('Unverified SdI connection'));
      socket.end();
    });
    socket.once('error', () => reject(new Error('SdI TLS handshake failed')));
    socket.once('close', () => { clearTimeout(timer); reject(new Error('SdI TLS connection closed')); });
  });
}

/** The live sender has no URL option, redirect handling, automatic retries, proxy or sandbox entry point. */
export function prepareProductionCall(env: NodeJS.ProcessEnv, secret: string, fileName: string, bytes: Uint8Array) {
  const client = productionClient(env, secret);
  const transmitter = env.SDI_TRANSMITTER;
  if (!fileName.startsWith('IT' + transmitter + '_') || !/^IT\d{11}_[A-Z0-9]{5}\.xml$/.test(fileName)) throw new Error('Invalid production transmitter');
  const message = buildRiceviFile(fileName, bytes);
  let used = false;
  return async (): Promise<RiceviFileResult> => {
    if (used) throw new Error('RiceviFile cannot be retried');
    used = true;
    const response = await new Promise<{ contentType: string; body: Buffer }>((resolve, reject) => {
      const req = request(SDI_PRODUCTION_URL, {
        method: 'POST', headers: message.headers, agent: false, ...client,
        signal: AbortSignal.timeout(17_000), maxHeaderSize: 16384,
      }, res => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('aborted', () => reject(new Error('Truncated SdI response')));
        if (res.statusCode !== 200 || res.headers['content-encoding']) {
          res.destroy();
          reject(new Error('Unexpected response from SdI'));
          return;
        }
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy();
            reject(new Error('Oversized SdI response'));
          } else chunks.push(chunk);
        });
        res.on('end', () => res.complete ? resolve({ contentType: res.headers['content-type'] ?? '', body: Buffer.concat(chunks) }) : reject(new Error('Incomplete SdI response')));
      });
      req.on('error', reject);
      req.end(message.body);
    });
    return parseRiceviFileResponse(response.contentType, response.body);
  };
}
