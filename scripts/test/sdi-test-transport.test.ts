import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { TLSSocket } from 'node:tls';
import { mediaType, parseMime } from '../../apps/sdi-gateway/src/mime.js';
import { buildRiceviFile, RICEVI_FILE_ACTION } from '../sdi-test/soap.js';
import { loadClientTls, testEndpoint, transmit, type ClientTls } from '../sdi-test/transport.js';

// A synthetic PKI made for this test only (never the operator's certificates): a CA, the TEST server name, a client.
let dir: string;
const file = (name: string) => path.join(dir, name);
const openssl = (args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 });
function ca(id: string) {
  openssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', file(`${id}.key`), '-out', file(`${id}.pem`), '-days', '2', '-subj', `/CN=Synthetic ${id}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign']);
}
function leaf(id: string, issuer: string, subject: string, extensions: string) {
  openssl(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', file(`${id}.key`), '-out', file(`${id}.csr`), '-subj', subject]);
  writeFileSync(file(`${id}.ext`), extensions);
  openssl(['x509', '-req', '-in', file(`${id}.csr`), '-CA', file(`${issuer}.pem`), '-CAkey', file(`${issuer}.key`), '-CAcreateserial', '-out', file(`${id}.pem`), '-days', '1', '-extfile', file(`${id}.ext`)]);
  chmodSync(file(`${id}.key`), 0o600);
}
const server = (id: string, issuer: string, host: string) => leaf(id, issuer, `/CN=${host}`, `subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\n`);

type Mode = 'ok' | 'ei02' | 'fault' | 'forbidden' | 'hang' | 'big';
let mode: Mode = 'ok';
const seen: Array<{ cn: string; protocol: string; headers: Record<string, string | string[] | undefined>; path: string; body: Buffer }> = [];
const servers: Server[] = [];
const fixture = (name: string) => readFileSync(new URL(`../../tests/integration/fixtures/${name}`, import.meta.url));
const AXIS2 = 'MIMEBoundary_9ccb9d5d06a8b5f9e3ab46d2ab5ca2a6ac8a5feaf80d1e7c';

async function listen(id: string, options: { maxVersion?: 'TLSv1.1' } = {}): Promise<number> {
  const instance = createServer({ key: readFileSync(file(`${id}.key`)), cert: readFileSync(file(`${id}.pem`)), ca: readFileSync(file('ca.pem')), requestCert: true, rejectUnauthorized: true, ...(options.maxVersion ? { minVersion: 'TLSv1', maxVersion: options.maxVersion } : {}) }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const socket = request.socket as TLSSocket;
      seen.push({ cn: String(socket.getPeerCertificate().subject?.CN), protocol: socket.getProtocol() ?? '', headers: request.headers, path: request.url ?? '', body: Buffer.concat(chunks) });
      if (mode === 'hang') return;
      if (mode === 'forbidden') { response.writeHead(403, { 'content-type': 'text/html' }).end('<html>Forbidden</html>'); return; }
      if (mode === 'big') { response.writeHead(200, { 'content-type': 'text/xml' }).end(Buffer.alloc(1024 * 1024 + 1, 32)); return; }
      if (mode === 'fault') { response.writeHead(500, { 'content-type': 'text/xml; charset=UTF-8' }).end(fixture('sdi-ricevi-file-fault.xml')); return; }
      if (mode === 'ei02') { response.writeHead(200, { 'content-type': 'text/xml; charset=UTF-8' }).end(fixture('sdi-ricevi-file-risposta-ei02.xml')); return; }
      // SdI answers through Axis2: MTOM even without attachments.
      const root = `<0.${AXIS2.slice(13)}@apache.org>`;
      response.writeHead(200, { 'content-type': `multipart/related; boundary="${AXIS2}"; type="application/xop+xml"; start="${root}"; start-info="text/xml"` });
      response.end(Buffer.concat([Buffer.from(`--${AXIS2}\r\nContent-Type: application/xop+xml; charset=UTF-8; type="text/xml"\r\nContent-Transfer-Encoding: binary\r\nContent-ID: ${root}\r\n\r\n`), fixture('sdi-ricevi-file-risposta.xml'), Buffer.from(`\r\n--${AXIS2}--`)]));
    });
  });
  servers.push(instance);
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return (instance.address() as { port: number }).port;
}

let tls: ClientTls;
const ports: Record<string, number> = {};
before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-sender-pki-'));
  ca('ca'); ca('rogue');
  server('server', 'ca', 'testservizi.fatturapa.it'); server('wrong-host', 'ca', 'other.invalid'); server('rogue-server', 'rogue', 'testservizi.fatturapa.it');
  leaf('client', 'ca', '/CN=SDI-12345678901', 'extendedKeyUsage=clientAuth\n');
  tls = loadClientTls({ cert: file('client.pem'), key: file('client.key'), ca: file('ca.pem') }, 'SDI-12345678901');
  for (const id of ['server', 'wrong-host', 'rogue-server']) ports[id] = await listen(id);
  ports.old = await listen('server', { maxVersion: 'TLSv1.1' });
});
after(() => {
  for (const instance of servers) { instance.closeAllConnections(); instance.close(); }
  rmSync(dir, { recursive: true, force: true });
});
const invoice = Buffer.from('<?xml version="1.0"?><SyntheticInvoice/>');
const call = () => buildRiceviFile('IT12345678901_abcde.xml', invoice);
const send = (port: number, timeoutMs?: number) => transmit(testEndpoint(), tls, call(), { dial: { host: '127.0.0.1', port }, ...(timeoutMs ? { timeoutMs } : {}) });

test('sends one MTOM RiceviFile over mutual TLS 1.2+ and reads the Axis2 MTOM answer', async () => {
  mode = 'ok'; seen.length = 0;
  const result = await send(ports.server!);
  assert.deepEqual({ ...result, tls: undefined }, { http_status: 200, tls: undefined, outcome: 'accepted', identificativo_sdi: '4157512', data_ora_ricezione: '2026-12-07T21:15:30.123+01:00' });
  assert.equal(result.tls?.peer, 'testservizi.fatturapa.it');
  assert.equal(seen.length, 1);
  const [request] = seen;
  assert.equal(request!.cn, 'SDI-12345678901');
  assert.match(request!.protocol, /^TLSv1\.[23]$/);
  assert.equal(request!.path, '/ricevi_file');
  assert.equal(request!.headers.host, 'testservizi.fatturapa.it');
  assert.equal(request!.headers.soapaction, `"${RICEVI_FILE_ACTION}"`);
  const mime = parseMime(request!.body, mediaType(String(request!.headers['content-type'])));
  assert.match(mime.root.toString(), /<ns2:fileSdIAccoglienza [^>]*><NomeFile>IT12345678901_abcde\.xml<\/NomeFile><File><xop:Include /);
  assert.deepEqual([...mime.attachments.values()], [invoice]);
});

test('classifies EI02, SOAP faults, HTTP errors and oversized answers; nothing is retried', async () => {
  seen.length = 0;
  mode = 'ei02'; assert.deepEqual((await send(ports.server!)).errore, 'EI02 servizio non disponibile');
  mode = 'fault'; assert.deepEqual(await send(ports.server!).then(result => [result.outcome, result.http_status, result.fault]), ['fault', 500, 'soapenv:Server: Synthetic fault for tests']);
  mode = 'forbidden'; assert.deepEqual(await send(ports.server!).then(result => [result.outcome, result.http_status]), ['http_error', 403]);
  mode = 'big'; assert.equal((await send(ports.server!)).outcome, 'unknown');
  assert.equal(seen.length, 4);
});

test('an unanswered call is unknown, never retried', async () => {
  mode = 'hang'; seen.length = 0;
  const result = await send(ports.server!, 500);
  assert.equal(result.outcome, 'unknown');
  assert.equal(seen.length, 1);
});

test('refuses a server outside the CA, a wrong host name and TLS below 1.2 before sending', async () => {
  seen.length = 0;
  const errors: string[] = [];
  for (const port of [ports['rogue-server']!, ports['wrong-host']!, ports.old!]) {
    const result = await send(port);
    assert.equal(result.outcome, 'not_sent');
    errors.push(result.error ?? '');
  }
  assert.match(errors[0]!, /certificate/i);
  assert.match(errors[1]!, /altnames|hostname/i);
  assert.match(errors[2]!, /protocol|version/i);
  assert.equal(seen.length, 0);
});

test('loads the client identity only from a private key file that matches the expected certificate', () => {
  const paths = { cert: file('client.pem'), key: file('client.key'), ca: file('ca.pem') };
  assert.throws(() => loadClientTls(paths, 'SDI-18689351007'), /not SDI-18689351007/);
  assert.throws(() => loadClientTls({ ...paths, key: file('server.key') }, 'SDI-12345678901'), /does not match/);
  assert.throws(() => loadClientTls(paths, 'SDI-12345678901', new Date(Date.now() + 3 * 86_400_000)), /not valid now/);
  chmodSync(file('client.key'), 0o644);
  try { assert.throws(() => loadClientTls(paths, 'SDI-12345678901'), /chmod 600/); } finally { chmodSync(file('client.key'), 0o600); }
  assert.throws(() => loadClientTls({ ...paths, ca: file('missing.pem') }, 'SDI-12345678901'), error => !String(error).includes(dir));
});

test('refuses production SdI and every endpoint outside the TEST allowlist before any socket opens', async () => {
  for (const url of ['https://servizi.fatturapa.it/ricevi_file', 'https://www.servizi.fatturapa.it/ricevi_file', 'https://SERVIZI.fatturapa.it./ricevi_file', 'http://servizi.fatturapa.it/ricevi_file']) {
    assert.throws(() => testEndpoint(url), /PRODUCTION/);
  }
  for (const url of ['http://testservizi.fatturapa.it/ricevi_file', 'https://testservizi.fatturapa.it/ricevi_notifica', 'https://testservizi.fatturapa.it:8443/ricevi_file', 'https://testservizi.fatturapa.it/ricevi_file?x=1', 'https://u:p@testservizi.fatturapa.it/ricevi_file', 'https://testservizi.fatturapa.it.example/ricevi_file', 'https://127.0.0.1/ricevi_file', 'not a url']) {
    assert.throws(() => testEndpoint(url), /Refused/);
  }
  assert.equal(testEndpoint('https://TESTSERVIZI.fatturapa.it:443/ricevi_file').href, 'https://testservizi.fatturapa.it/ricevi_file');
  seen.length = 0;
  await assert.rejects(transmit(new URL('https://servizi.fatturapa.it/ricevi_file'), tls, call(), { dial: { host: '127.0.0.1', port: ports.server! } }), /PRODUCTION/);
  assert.equal(seen.length, 0);
});
