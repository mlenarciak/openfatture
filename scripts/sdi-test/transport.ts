/**
 * The mutual-TLS transport to SdI TEST, and the guard that keeps it there.
 *
 * - The invoice endpoint is `TEST_ENDPOINT`: the host is the server certificate of the official KitDiTest
 *   (`testservizi.fatturapa.it.cer`, "certificato SERVER esposto dai servizi di test del Sistema di Interscambio"),
 *   the path `/ricevi_file` is the official SdIRiceviFile_v1.0.wsdl address (`http://servizi.fatturapa.it/ricevi_file`,
 *   the production host). PA TEST outcomes have a separate fixed path from SdIRiceviNotifica_v1.0.wsdl.
 *   Neither caller can redirect the other or reach the production host.
 * - The server is verified against one CA only, the kit's `caentrate.cer` (pinned by fingerprint: it issues the TEST
 *   server certificate), with the hostname check, on TLS 1.2 as the channel rules prescribe (Specifiche tecniche SdI
 *   1.8.4 §3.1.2). With 1.2 a refused client certificate fails inside the handshake, so it is never an `unknown` send.
 * - The client key is read once from a private file into a TLS context; it is never printed, logged or journaled.
 *   CA, protocol and cipher list are explicit, so Node's process-wide TLS options cannot change them; options that
 *   could still matter (key log, OpenSSL configuration, proxy, lenient HTTP parser, inspector, config file) are
 *   refused, in any spelling, and an active key log or inspector is detected at run time however it was set.
 *   `--require`/`--import` are out of scope: whoever controls them controls the process and its key.
 * - Nothing is retried: one call, one answer (or an `unknown` outcome the operator checks in the portal).
 */
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { request, type RequestOptions } from 'node:https';
import { url as inspectorUrl } from 'node:inspector';
import { Socket } from 'node:net';
import { createSecureContext, TLSSocket, type ConnectionOptions, type SecureContext } from 'node:tls';
import type { ResultEntry } from './journal.js';
import { ERRORI, ESITO_ACTION, MAX_RESPONSE_BYTES, RICEVI_FILE_ACTION, parseRiceviFileResponse, printable, type RiceviFileRequest } from './soap.js';

export const TEST_ENDPOINT = 'https://testservizi.fatturapa.it/ricevi_file';
export const TEST_ESITO_ENDPOINT = 'https://testservizi.fatturapa.it/ricevi_notifica';
const ALLOWED = Object.freeze([TEST_ENDPOINT]);
/** Production SdI hosts (the official WSDL address and its www alias). */
const PRODUCTION = /^(?:www\.)?servizi\.fatturapa\.it\.?$/i;
/** SHA-256 of the kit's `caentrate.cer` (PEM; CN CA Agenzia delle Entrate, until 2038-12-01), issuer of testservizi.fatturapa.it.cer. */
export const TEST_SERVER_CA_SHA256 = 'b2657d27fb5bb14c4eb3b550d58ae7d9833cdc0858fa4701feb5c49c5f8e6f66';
const TLS_VERSION = 'TLSv1.2';
/**
 * Node's default cipher list, fixed here so `--tls-cipher-list` or an OpenSSL configuration cannot change it. It
 * prefers ECDHE/DHE with AEAD or SHA-2, but through HIGH it still allows RSA key exchange and SHA-1 CBC suites if the
 * server insists: the TEST server's suites are not published, and a failed handshake would only cost a name. The
 * journal records the negotiated suite.
 */
const CIPHERS = 'ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA';

/** The validated endpoint. Refuses production first, then anything outside the TEST allowlist. */
export function testEndpoint(raw: string = TEST_ENDPOINT): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Refused: the endpoint is not a URL'); }
  if (PRODUCTION.test(url.hostname)) throw new Error('Refused: servizi.fatturapa.it is the PRODUCTION SdI. This tool sends to SdI TEST only.');
  if (!ALLOWED.includes(url.href) || url.username || url.password) throw new Error(`Refused: only the SdI TEST endpoint ${TEST_ENDPOINT} is allowed`);
  return url;
}

/** Node options the explicit TLS options do not neutralise (names as Node reads them: `_` and `-` are the same). */
const REFUSED_FLAGS = Object.freeze(['tls-keylog', 'openssl-config', 'openssl-legacy-provider', 'openssl-shared-config', 'use-env-proxy', 'insecure-http-parser', 'experimental-config-file', 'experimental-default-config-file', 'inspect', 'inspect-brk', 'inspect-wait']);

/**
 * Refuses a Node environment that the explicit TLS options do not neutralise: a TLS key log, an OpenSSL configuration
 * or provider, a proxy, a lenient HTTP parser, an inspector, a Node config file, and NODE_TLS_REJECT_UNAUTHORIZED
 * (ignored here, but a sign of a weakened shell). Trust store, protocol and cipher flags need no refusal: CA, versions
 * and ciphers are explicit. Flags are matched by name in any spelling; an active key log or inspector is also
 * detected in this process, which covers a config file or a spelling the list misses.
 */
export function assertTlsEnvironment(env: NodeJS.ProcessEnv = process.env, execArgv: readonly string[] = process.execArgv): void {
  // Node reads double quotes and backslash escapes inside a NODE_OPTIONS token, so they are dropped before matching;
  // single quotes are dropped too (literal for Node: this only adds refusals, never a miss).
  const names = [...(env.NODE_OPTIONS ?? '').replace(/["'\\]/g, '').split(/\s+/), ...execArgv].map(token => token.replace(/^["']+/, '')).filter(token => token.startsWith('--'))
    .map(token => token.slice(2).split('=')[0]!.replaceAll('_', '-'));
  const refused = names.find(name => REFUSED_FLAGS.includes(name));
  if (refused) throw new Error(`Refused: the Node option --${refused} is set (NODE_OPTIONS or flags): unset it`);
  for (const name of ['NODE_TLS_REJECT_UNAUTHORIZED', 'OPENSSL_CONF', 'OPENSSL_MODULES', 'NODE_USE_ENV_PROXY', 'SSLKEYLOGFILE']) {
    if (env[name] !== undefined && env[name] !== '') throw new Error(`Refused: ${name} is set: unset it before sending`);
  }
  if (inspectorUrl()) throw new Error('Refused: the Node inspector is active in this process');
  // Node attaches its key-log writer to every TLS socket it creates; an unconnected one shows it without any I/O.
  const probe = new TLSSocket(new Socket());
  const keylog = probe.listenerCount('keylog') > 0;
  probe.destroy();
  if (keylog) throw new Error('Refused: a TLS key log is active in this process (--tls-keylog, in any form)');
}

export interface ClientTls { readonly context: SecureContext; readonly subject: string; readonly validTo: string; readonly sha256: string }

/** Reads a file through one descriptor; `secret` files must be regular, owned by the caller and not group/other readable. */
function readChecked(path: string, label: string, secret: boolean): Buffer {
  let fd: number;
  // O_NONBLOCK: a FIFO opens at once and is refused below as not a regular file, instead of hanging.
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); } catch { throw new Error(`Cannot read the ${label}`); }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`The ${label} is not a regular file`);
    if (secret && (stat.mode & 0o077 || (typeof process.getuid === 'function' && stat.uid !== process.getuid()))) throw new Error(`The ${label} file must be yours and not readable by group or others (chmod 600)`);
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** Exactly one certificate (PEM or DER) per file: a bundle in any armour, or DER with trailing bytes, is refused. */
function oneCertificate(bytes: Buffer, label: string): X509Certificate {
  const text = bytes.toString('latin1');
  const armours = (text.match(/-----BEGIN [^-\r\n]*-----/g) ?? []).length;
  if (armours > 1 || /PRIVATE KEY-----/.test(text)) throw new Error(`The ${label} file must hold exactly one certificate`);
  let certificate: X509Certificate;
  try { certificate = new X509Certificate(bytes); } catch { throw new Error(`The ${label} is not a PEM or DER certificate`); }
  if (armours === 0 && certificate.raw.length !== bytes.length) throw new Error(`The ${label} file must hold exactly one certificate`);
  return certificate;
}

/**
 * Loads and checks the client identity and the server CA, and builds the TLS context, so any TLS error surfaces before
 * a name is spent. Errors never carry file contents or paths.
 */
export function loadClientTls(paths: { cert: string; key: string; ca: string }, expected: { commonName: string; caSha256?: string }, now = new Date()): ClientTls {
  const certificate = oneCertificate(readChecked(paths.cert, 'client certificate', false), 'client certificate');
  const key = readChecked(paths.key, 'client key', true);
  const ca = oneCertificate(readChecked(paths.ca, 'server CA', false), 'server CA');
  const caSha256 = ca.fingerprint256.replaceAll(':', '').toLowerCase();
  if (!ca.ca || !ca.checkIssued(ca) || !ca.verify(ca.publicKey)) throw new Error('The server CA must be a self-signed CA certificate');
  if (caSha256 !== (expected.caSha256 ?? TEST_SERVER_CA_SHA256)) throw new Error('The server CA is not the kit\'s caentrate.cer (CA Agenzia delle Entrate, SHA-256 B2:65:7D:27…)');
  let matches = false;
  try { matches = certificate.checkPrivateKey(createPrivateKey(key)); } catch { throw new Error('The client key cannot be read as an unencrypted private key'); }
  if (!matches) throw new Error('The client key does not match the client certificate');
  const commonName = /^CN=(.+)$/m.exec(certificate.subject)?.[1];
  if (commonName !== expected.commonName) throw new Error(`The client certificate is not ${expected.commonName}`);
  if (now < new Date(certificate.validFrom) || now > new Date(certificate.validTo)) throw new Error('The client certificate is not valid now');
  let context: SecureContext;
  try { context = createSecureContext({ cert: certificate.toString(), key, ca: ca.toString(), minVersion: TLS_VERSION, maxVersion: TLS_VERSION, ciphers: CIPHERS }); } catch { throw new Error('The TLS context cannot be built from the client certificate and key'); }
  return { context, subject: commonName, validTo: new Date(certificate.validTo).toISOString(), sha256: certificate.fingerprint256.replaceAll(':', '').toLowerCase() };
}

export interface HttpAnswer { readonly status: number; readonly contentType: string; readonly body: Buffer; readonly tls: { protocol: string; cipher: string; peer: string; peerSha256: string } }
/** `sent: false` only when the request provably never left: the TLS handshake had not completed. */
export class TransportError extends Error {
  constructor(message: string, readonly sent: boolean) { super(message); this.name = 'TransportError'; }
}

export interface PostOptions {
  readonly timeoutMs?: number;
  /** Tests only: a loopback TCP destination (like curl --resolve). TLS still verifies the TEST host name against the CA. */
  readonly dial?: { readonly host: '127.0.0.1' | '::1'; readonly port: number };
}

/** The loopback test seam: refused (thrown) for anything else, before a socket opens. */
function checkDial(options: PostOptions): void {
  if (options.dial && !['127.0.0.1', '::1'].includes(options.dial.host)) throw new Error('Refused: dial is a loopback test seam');
}

/** One POST of `call` to the validated TEST endpoint over mutual TLS. */
export function postSoap(endpoint: URL, tls: ClientTls, call: RiceviFileRequest, options: PostOptions = {}): Promise<HttpAnswer> {
  const url = testEndpoint(endpoint.href);
  if (call.headers.SOAPAction !== `"${RICEVI_FILE_ACTION}"`) throw new Error('Expected RiceviFile SOAPAction');
  return post(url, tls, call, options);
}

/** No URL argument. This is the only second path the TEST operator can reach. */
export function postNotificaEsito(tls: ClientTls, call: RiceviFileRequest, options: PostOptions = {}): Promise<HttpAnswer> {
  assertTlsEnvironment();
  if (call.headers.SOAPAction !== `"${ESITO_ACTION}"`) throw new Error('Expected NotificaEsito SOAPAction');
  return post(new URL(TEST_ESITO_ENDPOINT), tls, call, options);
}

function post(url: URL, tls: ClientTls, call: RiceviFileRequest, options: PostOptions): Promise<HttpAnswer> {
  checkDial(options);
  const timeout = options.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    let handshake = false, settled = false;
    const finish = (error?: Error, answer?: HttpAnswer) => { if (settled) return; settled = true; if (error) reject(error); else resolve(answer!); };
    let req: ReturnType<typeof request>;
    try {
      // `secureContext` reaches tls.connect through the agent (Node's typings omit it from https.RequestOptions).
      const requestOptions: RequestOptions & Pick<ConnectionOptions, 'secureContext'> = {
        method: 'POST', host: options.dial?.host ?? url.hostname, port: options.dial?.port ?? 443, path: url.pathname,
        servername: url.hostname, headers: { Host: url.host, 'User-Agent': 'openfatture-sdi-test-send', Connection: 'close', ...call.headers },
        secureContext: tls.context, minVersion: TLS_VERSION, maxVersion: TLS_VERSION, ciphers: CIPHERS, rejectUnauthorized: true, agent: false, insecureHTTPParser: false, timeout, signal: AbortSignal.timeout(timeout),
      };
      req = request(requestOptions, response => {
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
          tls: { protocol: socket.getProtocol() ?? '', cipher: socket.getCipher()?.name ?? '', peer: [peer.subject?.CN ?? ''].flat().join(','), peerSha256: (peer.fingerprint256 ?? '').replaceAll(':', '').toLowerCase() },
        }));
      });
    } catch (error) {
      finish(new TransportError(`TLS connection to SdI TEST failed: ${(error as Error).message}`, false));
      return;
    }
    req.on('socket', socket => socket.once('secureConnect', () => { handshake = true; }));
    req.on('timeout', () => req.destroy(new Error('timed out')));
    // Before the handshake completes no request byte can have left; after it, SdI may have the file.
    req.on('error', error => finish(new TransportError(`${handshake ? 'No answer from SdI TEST' : 'TLS connection to SdI TEST failed'}: ${error.message}`, handshake)));
    req.end(call.body);
  });
}

/**
 * One call and its classification; never retries. Refusals (endpoint, environment, dial) throw; everything after them
 * is an outcome. Only an answer SdI could not have produced without taking the file is `accepted`; what may or may not
 * have reached SdI is `unknown` (or `http_error`, `fault`: the CLI sends the operator to Flussi for all three). Text
 * from the server is stripped of control characters before it is printed or journaled.
 */
export async function transmit(endpoint: URL, tls: ClientTls, call: RiceviFileRequest, options: PostOptions = {}): Promise<ResultEntry> {
  testEndpoint(endpoint.href);
  checkDial(options);
  assertTlsEnvironment();
  let answer;
  try { answer = await postSoap(endpoint, tls, call, options); } catch (error) {
    return { outcome: error instanceof TransportError && !error.sent ? 'not_sent' : 'unknown', error: printable((error as Error).message).slice(0, 300) };
  }
  const base = { http_status: answer.status, tls: { protocol: answer.tls.protocol, cipher: answer.tls.cipher, peer: printable(answer.tls.peer), peer_sha256: answer.tls.peerSha256 } };
  let parsed;
  try { parsed = await parseRiceviFileResponse(answer.contentType, answer.body); } catch (error) {
    // A 200 we cannot read may still mean SdI took the file; another status without a SOAP answer is an HTTP error.
    return { ...base, outcome: answer.status === 200 ? 'unknown' : 'http_error', error: printable((error as Error).message).slice(0, 300) };
  }
  if (parsed.kind === 'fault') return { ...base, outcome: 'fault', fault: printable(`${parsed.faultcode}: ${parsed.faultstring}`).slice(0, 500) };
  const ids = { identificativo_sdi: parsed.identificativoSdI, data_ora_ricezione: parsed.dataOraRicezione };
  if (parsed.errore) return { ...base, outcome: 'refused', ...ids, errore: `${parsed.errore} ${ERRORI[parsed.errore]}` };
  return { ...base, outcome: answer.status === 200 ? 'accepted' : 'unknown', ...ids };
}
