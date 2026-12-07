/**
 * The mutual-TLS transport to SdI TEST, and the guard that keeps it there.
 *
 * - The only endpoint is `TEST_ENDPOINT`: the host is the server certificate of the official KitDiTest
 *   (`testservizi.fatturapa.it.cer`, "certificato SERVER esposto dai servizi di test del Sistema di Interscambio"),
 *   the path `/ricevi_file` is the official SdIRiceviFile_v1.0.wsdl address (`http://servizi.fatturapa.it/ricevi_file`,
 *   the production host). Any other URL is refused before a socket opens; `servizi.fatturapa.it` with an explicit message.
 * - The server is verified against the given CA only (the kit's `caentrate.pem`, which issues the TEST server
 *   certificate) with the hostname check, TLS 1.2 or later; the production server's Sectigo chain would fail it too.
 * - The client key is read from a 0600 file into memory and handed to TLS; it is never printed, logged or journaled.
 * - Nothing is retried: one call, one answer (or an `unknown` outcome the operator checks in the portal).
 */
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { ResultEntry } from './journal.js';
import { ERRORI, MAX_RESPONSE_BYTES, parseRiceviFileResponse, type RiceviFileRequest } from './soap.js';

export const TEST_ENDPOINT = 'https://testservizi.fatturapa.it/ricevi_file';
const ALLOWED = Object.freeze([TEST_ENDPOINT]);
/** Production SdI hosts (the official WSDL address and its www alias). */
const PRODUCTION = /^(?:www\.)?servizi\.fatturapa\.it\.?$/i;

/** The validated endpoint. Refuses production first, then anything outside the TEST allowlist. */
export function testEndpoint(raw: string = TEST_ENDPOINT): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Refused: the endpoint is not a URL'); }
  if (PRODUCTION.test(url.hostname)) throw new Error('Refused: servizi.fatturapa.it is the PRODUCTION SdI. This tool sends to SdI TEST only.');
  if (!ALLOWED.includes(url.href) || url.username || url.password) throw new Error(`Refused: only the SdI TEST endpoint ${TEST_ENDPOINT} is allowed`);
  return url;
}

export interface ClientTls { readonly cert: Buffer; readonly key: Buffer; readonly ca: Buffer; readonly subject: string; readonly validTo: string; readonly sha256: string }

/** Loads and checks the client identity and the server CA. Errors never carry file contents or paths. */
export function loadClientTls(paths: { cert: string; key: string; ca: string }, expectedCommonName: string, now = new Date()): ClientTls {
  const read = (label: string, path: string) => {
    try { return readFileSync(path); } catch { throw new Error(`Cannot read the ${label}`); }
  };
  let mode: number;
  try { mode = statSync(paths.key).mode; } catch { throw new Error('Cannot read the client key'); }
  if (mode & 0o077) throw new Error('The client key file must not be readable by group or others (chmod 600)');
  const cert = read('client certificate', paths.cert), key = read('client key', paths.key), ca = read('server CA', paths.ca);
  let certificate: X509Certificate;
  try { certificate = new X509Certificate(cert); } catch { throw new Error('The client certificate is not a PEM/DER certificate'); }
  try { new X509Certificate(ca); } catch { throw new Error('The server CA is not a PEM/DER certificate'); }
  let matches = false;
  try { matches = certificate.checkPrivateKey(createPrivateKey(key)); } catch { throw new Error('The client key cannot be read as an unencrypted private key'); }
  if (!matches) throw new Error('The client key does not match the client certificate');
  const commonName = /^CN=(.+)$/m.exec(certificate.subject)?.[1];
  if (commonName !== expectedCommonName) throw new Error(`The client certificate is not ${expectedCommonName}`);
  if (now < new Date(certificate.validFrom) || now > new Date(certificate.validTo)) throw new Error('The client certificate is not valid now');
  return { cert, key, ca, subject: commonName, validTo: new Date(certificate.validTo).toISOString(), sha256: certificate.fingerprint256.replaceAll(':', '').toLowerCase() };
}

export interface HttpAnswer { readonly status: number; readonly contentType: string; readonly body: Buffer; readonly tls: { protocol: string; peer: string; peerSha256: string } }
/** `sent: false` only when the request provably never left: the TLS handshake had not completed. */
export class TransportError extends Error {
  constructor(message: string, readonly sent: boolean) { super(message); this.name = 'TransportError'; }
}

export interface PostOptions {
  readonly timeoutMs?: number;
  /** Tests only: the TCP destination (like curl --resolve). TLS still verifies the TEST host name against the CA. */
  readonly dial?: { readonly host: string; readonly port: number };
}

/** One POST of `call` to the validated TEST endpoint over mutual TLS. */
export function postSoap(endpoint: URL, tls: ClientTls, call: RiceviFileRequest, options: PostOptions = {}): Promise<HttpAnswer> {
  const url = testEndpoint(endpoint.href);
  const timeout = options.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    let handshake = false, settled = false;
    const finish = (error?: Error, answer?: HttpAnswer) => { if (settled) return; settled = true; if (error) reject(error); else resolve(answer!); };
    const req = request({
      method: 'POST', host: options.dial?.host ?? url.hostname, port: options.dial?.port ?? 443, path: url.pathname,
      servername: url.hostname, headers: { Host: url.host, 'User-Agent': 'openfatture-sdi-test-send', Connection: 'close', ...call.headers },
      cert: tls.cert, key: tls.key, ca: tls.ca, minVersion: 'TLSv1.2', rejectUnauthorized: true, agent: false, timeout, signal: AbortSignal.timeout(timeout),
    }, response => {
      const socket = response.socket as TLSSocket;
      const peer = socket.getPeerCertificate();
      const chunks: Buffer[] = []; let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) { req.destroy(); finish(new TransportError('The SdI response exceeds 1 MiB', true)); return; }
        chunks.push(chunk);
      });
      response.on('error', error => finish(new TransportError(`Response interrupted: ${error.message}`, true)));
      response.on('end', () => finish(undefined, {
        status: response.statusCode ?? 0, contentType: String(response.headers['content-type'] ?? ''), body: Buffer.concat(chunks, bytes),
        tls: { protocol: socket.getProtocol() ?? '', peer: [peer.subject?.CN ?? ''].flat().join(','), peerSha256: (peer.fingerprint256 ?? '').replaceAll(':', '').toLowerCase() },
      }));
    });
    req.on('socket', socket => socket.once('secureConnect', () => { handshake = true; }));
    req.on('timeout', () => req.destroy(new Error('timed out')));
    // Before the handshake completes no request byte can have left; after it, SdI may have the file.
    req.on('error', error => finish(new TransportError(`${handshake ? 'No answer from SdI TEST' : 'TLS connection to SdI TEST failed'}: ${error.message}`, handshake)));
    req.end(call.body);
  });
}

/** One call and its classification; never throws, never retries. */
export async function transmit(endpoint: URL, tls: ClientTls, call: RiceviFileRequest, options: PostOptions = {}): Promise<ResultEntry> {
  testEndpoint(endpoint.href); // a refusal is an error, never an outcome
  let answer;
  try { answer = await postSoap(endpoint, tls, call, options); } catch (error) {
    return { outcome: error instanceof TransportError && !error.sent ? 'not_sent' : 'unknown', error: (error as Error).message.slice(0, 300) };
  }
  const base = { http_status: answer.status, tls: { protocol: answer.tls.protocol, peer: answer.tls.peer, peer_sha256: answer.tls.peerSha256 } };
  let parsed;
  try { parsed = await parseRiceviFileResponse(answer.contentType, answer.body); } catch (error) {
    // A 200 we cannot read may still mean SdI took the file.
    return { ...base, outcome: answer.status === 200 ? 'unknown' : 'http_error', error: (error as Error).message.slice(0, 300) };
  }
  if (parsed.kind === 'fault') return { ...base, outcome: 'fault', fault: `${parsed.faultcode}: ${parsed.faultstring}`.slice(0, 500) };
  return {
    ...base, outcome: parsed.errore || answer.status !== 200 ? 'refused' : 'accepted', identificativo_sdi: parsed.identificativoSdI, data_ora_ricezione: parsed.dataOraRicezione,
    ...(parsed.errore ? { errore: `${parsed.errore} ${ERRORI[parsed.errore]}` } : {}),
  };
}
