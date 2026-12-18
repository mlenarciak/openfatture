import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { TLSSocket } from 'node:tls';
import { mediaType, parseMime } from '../../apps/sdi-gateway/src/mime.js';
import { Journal } from '../sdi-test/journal.js';
import { TRANSMITTER } from '../sdi-test/scenarios.js';
import { verifyPaDelivery } from '../sdi-test/pa-receipts.js';
import { checkSignedPa, paName, paSample, sha256 } from '../sdi-test/pa.js';
import { prepareOutcome, transmitOutcome } from '../sdi-test/pa-esito.js';
import { buildRiceviFile, RICEVI_FILE_ACTION, ESITO_ACTION, SOAP_NS, RECEIVE_TYPES_NS } from '../sdi-test/soap.js';
import { assertTlsEnvironment, loadClientTls, postSoap, postNotificaEsito, testEndpoint, transmit, TEST_ESITO_ENDPOINT, TEST_SERVER_CA_SHA256, type ClientTls } from '../sdi-test/transport.js';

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

type Mode = 'ok' | 'rejectEC' | 'acceptEC' | 'ei02' | 'fault' | 'forbidden' | 'hang' | 'big' | 'odd' | 'escapes';
let mode: Mode = 'ok';
const seen: Array<{ cn: string; protocol: string; headers: Record<string, string | string[] | undefined>; path: string; body: Buffer }> = [];
const servers: Server[] = [];
const fixture = (name: string) => readFileSync(new URL(`../../tests/integration/fixtures/${name}`, import.meta.url));
const AXIS2 = 'MIMEBoundary_9ccb9d5d06a8b5f9e3ab46d2ab5ca2a6ac8a5feaf80d1e7c';

async function listen(id: string, options: { minVersion?: 'TLSv1' | 'TLSv1.3'; maxVersion?: 'TLSv1.1' | 'TLSv1.3' } = {}): Promise<number> {
  const instance = createServer({ key: readFileSync(file(`${id}.key`)), cert: readFileSync(file(`${id}.pem`)), ca: readFileSync(file('ca.pem')), requestCert: true, rejectUnauthorized: true, ...options }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const socket = request.socket as TLSSocket;
      seen.push({ cn: String(socket.getPeerCertificate().subject?.CN), protocol: socket.getProtocol() ?? '', headers: request.headers, path: request.url ?? '', body: Buffer.concat(chunks) });
      if (mode === 'hang') return;
      if (mode === 'rejectEC' || mode === 'acceptEC') {
        // Structural stub only. The local TLS peer is synthetic and these are not signed agency receipts.
        const stub = '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="urn:test"/><ds:SignatureMethod Algorithm="urn:test"/><ds:Reference><ds:DigestMethod Algorithm="urn:test"/><ds:DigestValue>YQ==</ds:DigestValue></ds:Reference></ds:SignedInfo><ds:SignatureValue>YQ==</ds:SignatureValue></ds:Signature>';
        const se = Buffer.from(`<m:ScartoEsitoCommittente xmlns:m="http://www.fatturapa.gov.it/sdi/messaggi/v1.0" versione="1.0"><IdentificativoSdI>99118</IdentificativoSdI><Scarto>EN00</Scarto><MessageId>123</MessageId>${stub}</m:ScartoEsitoCommittente>`).toString('base64');
        const result = mode === 'rejectEC' ? `<Esito>ES00</Esito><ScartoEsito><NomeFile>IT${TRANSMITTER.id}_PA2AT_SE_001.xml</NomeFile><File>${se}</File></ScartoEsito>` : '<Esito>ES01</Esito>';
        response.writeHead(200, { 'content-type': 'text/xml' }).end(`<s:Envelope xmlns:s="${SOAP_NS}"><s:Body><r:rispostaSdINotificaEsito xmlns:r="${RECEIVE_TYPES_NS}">${result}</r:rispostaSdINotificaEsito></s:Body></s:Envelope>`);
        return;
      }
      if (mode === 'forbidden') { response.writeHead(403, { 'content-type': 'text/html' }).end('<html>Forbidden</html>'); return; }
      if (mode === 'odd') { response.writeHead(502, { 'content-type': 'text/xml' }).end(fixture('sdi-ricevi-file-risposta.xml')); return; }
      if (mode === 'big') { response.writeHead(200, { 'content-type': 'text/xml' }).end(Buffer.alloc(1024 * 1024 + 1, 32)); return; }
      if (mode === 'fault') { response.writeHead(500, { 'content-type': 'text/xml; charset=UTF-8' }).end(fixture('sdi-ricevi-file-fault.xml')); return; }
      if (mode === 'escapes') { response.writeHead(500, { 'content-type': 'text/xml; charset=UTF-8' }).end(fixture('sdi-ricevi-file-fault.xml').toString().replace('Synthetic', 'ok\u009b2J\u009b31mFORGED')); return; }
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
let caSha256: string;
const ports: Record<string, number> = {};
const expected = () => ({ commonName: 'SDI-12345678901', caSha256 });
before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-sender-pki-'));
  ca('ca'); ca('rogue');
  server('server', 'ca', 'testservizi.fatturapa.it'); server('wrong-host', 'ca', 'other.invalid'); server('rogue-server', 'rogue', 'testservizi.fatturapa.it');
  leaf('client', 'ca', '/CN=SDI-12345678901', 'extendedKeyUsage=clientAuth\n');
  caSha256 = new X509Certificate(readFileSync(file('ca.pem'))).fingerprint256.replaceAll(':', '').toLowerCase();
  // A DER client certificate works as well as PEM (normalised before TLS).
  openssl(['x509', '-in', file('client.pem'), '-outform', 'DER', '-out', file('client.der')]);
  tls = loadClientTls({ cert: file('client.der'), key: file('client.key'), ca: file('ca.pem') }, expected());
  for (const id of ['server', 'wrong-host', 'rogue-server']) ports[id] = await listen(id);
  ports.old = await listen('server', { minVersion: 'TLSv1', maxVersion: 'TLSv1.1' });
  ports.tls13 = await listen('server', { minVersion: 'TLSv1.3' });
});
after(() => {
  for (const instance of servers) { instance.closeAllConnections(); instance.close(); }
  rmSync(dir, { recursive: true, force: true });
});
const invoice = Buffer.from('<?xml version="1.0"?><SyntheticInvoice/>');
const call = () => buildRiceviFile('IT12345678901_abcde.xml', invoice);
const send = (port: number, timeoutMs?: number) => transmit(testEndpoint(), tls, call(), { dial: { host: '127.0.0.1', port }, ...(timeoutMs ? { timeoutMs } : {}) });

test('sends one MTOM RiceviFile over mutual TLS 1.2 and reads the Axis2 MTOM answer', async () => {
  mode = 'ok'; seen.length = 0;
  const result = await send(ports.server!);
  assert.deepEqual({ ...result, tls: undefined }, { http_status: 200, tls: undefined, outcome: 'accepted', identificativo_sdi: '4157512', data_ora_ricezione: '2026-12-07T21:15:30.123+01:00' });
  assert.equal(result.tls?.peer, 'testservizi.fatturapa.it');
  assert.equal(result.tls?.protocol, 'TLSv1.2');
  assert.ok(result.tls?.cipher);
  assert.equal(seen.length, 1);
  const [request] = seen;
  assert.equal(request!.cn, 'SDI-12345678901');
  assert.equal(request!.protocol, 'TLSv1.2');
  assert.equal(request!.path, '/ricevi_file');
  assert.equal(request!.headers.host, 'testservizi.fatturapa.it');
  assert.equal(request!.headers.soapaction, `"${RICEVI_FILE_ACTION}"`);
  const mime = parseMime(request!.body, mediaType(String(request!.headers['content-type'])));
  assert.match(mime.root.toString(), /<ns2:fileSdIAccoglienza [^>]*><NomeFile>IT12345678901_abcde\.xml<\/NomeFile><File><xop:Include /);
  assert.deepEqual([...mime.attachments.values()], [invoice]);
});

test('classifies EI02, SOAP faults, HTTP errors and oversized answers; nothing is retried', async () => {
  seen.length = 0;
  mode = 'odd'; assert.deepEqual(await send(ports.server!).then(result => [result.outcome, result.http_status, result.identificativo_sdi]), ['unknown', 502, '4157512']);
  mode = 'ei02'; assert.deepEqual((await send(ports.server!)).errore, 'EI02 servizio non disponibile');
  mode = 'fault'; assert.deepEqual(await send(ports.server!).then(result => [result.outcome, result.http_status, result.fault]), ['fault', 500, 'soapenv:Server: Synthetic fault for tests']);
  mode = 'forbidden'; assert.deepEqual(await send(ports.server!).then(result => [result.outcome, result.http_status]), ['http_error', 403]);
  mode = 'big'; assert.equal((await send(ports.server!)).outcome, 'unknown');
  // Server text reaches the terminal and the journal without control characters (no terminal escapes).
  mode = 'escapes'; assert.equal((await send(ports.server!)).fault, 'soapenv:Server: ok?2J?31mFORGED fault for tests');
  assert.equal(seen.length, 6);
});

test('an unanswered call is unknown, never retried', async () => {
  mode = 'hang'; seen.length = 0;
  const result = await send(ports.server!, 500);
  assert.equal(result.outcome, 'unknown');
  assert.equal(seen.length, 1);
});

test('refuses a server outside the CA, a wrong host name and TLS other than 1.2 before sending', async () => {
  mode = 'ok'; seen.length = 0;
  const errors: string[] = [];
  for (const port of [ports['rogue-server']!, ports['wrong-host']!, ports.old!, ports.tls13!]) {
    const result = await send(port);
    assert.equal(result.outcome, 'not_sent');
    errors.push(result.error ?? '');
  }
  assert.match(errors[0]!, /certificate/i);
  assert.match(errors[1]!, /altnames|hostname/i);
  assert.match(errors[2]!, /protocol|version/i);
  assert.match(errors[3]!, /protocol|version/i);
  assert.equal(seen.length, 0);
});

test('loads the client identity only from a private key file that matches the expected certificate', () => {
  const paths = { cert: file('client.pem'), key: file('client.key'), ca: file('ca.pem') };
  assert.throws(() => loadClientTls(paths, { ...expected(), commonName: 'SDI-18689351007' }), /not SDI-18689351007/);
  assert.throws(() => loadClientTls({ ...paths, key: file('server.key') }, expected()), /does not match/);
  assert.throws(() => loadClientTls(paths, expected(), new Date(Date.now() + 3 * 86_400_000)), /not valid now/);
  chmodSync(file('client.key'), 0o644);
  try { assert.throws(() => loadClientTls(paths, expected()), /chmod 600/); } finally { chmodSync(file('client.key'), 0o600); }
  assert.throws(() => loadClientTls({ ...paths, ca: file('missing.pem') }, expected()), error => !String(error).includes(dir));
  assert.throws(() => loadClientTls({ ...paths, key: dir }, expected()), /regular file/);
  // A FIFO never blocks the run: it is not a regular file.
  execFileSync('mkfifo', [file('key.fifo')]);
  assert.throws(() => loadClientTls({ ...paths, key: file('key.fifo') }, expected()), /regular file/);
});

test('trusts exactly one server CA, the pinned caentrate.cer, never a bundle or a leaf', () => {
  const paths = { cert: file('client.pem'), key: file('client.key'), ca: file('ca.pem') };
  assert.equal(TEST_SERVER_CA_SHA256, 'b2657d27fb5bb14c4eb3b550d58ae7d9833cdc0858fa4701feb5c49c5f8e6f66');
  assert.throws(() => loadClientTls(paths, { commonName: 'SDI-12345678901' }), /caentrate\.cer/);
  writeFileSync(file('bundle.pem'), Buffer.concat([readFileSync(file('ca.pem')), readFileSync(file('rogue.pem'))]));
  assert.throws(() => loadClientTls({ ...paths, ca: file('bundle.pem') }, expected()), /exactly one certificate/);
  // Other armours and DER concatenations are bundles too.
  writeFileSync(file('bundle-x509.pem'), Buffer.concat([readFileSync(file('ca.pem')), Buffer.from(readFileSync(file('rogue.pem'), 'latin1').replaceAll('CERTIFICATE', 'X509 CERTIFICATE'), 'latin1')]));
  assert.throws(() => loadClientTls({ ...paths, ca: file('bundle-x509.pem') }, expected()), /exactly one certificate/);
  const der = (id: string) => new X509Certificate(readFileSync(file(`${id}.pem`))).raw;
  writeFileSync(file('bundle.der'), Buffer.concat([der('ca'), der('rogue')]));
  assert.throws(() => loadClientTls({ ...paths, ca: file('bundle.der') }, expected()), /exactly one certificate/);
  writeFileSync(file('ca.der'), der('ca'));
  assert.doesNotThrow(() => loadClientTls({ ...paths, ca: file('ca.der') }, expected()));
  const leafSha = new X509Certificate(readFileSync(file('server.pem'))).fingerprint256.replaceAll(':', '').toLowerCase();
  assert.throws(() => loadClientTls({ ...paths, ca: file('server.pem') }, { ...expected(), caSha256: leafSha }), /self-signed CA/);
  assert.throws(() => loadClientTls({ ...paths, cert: file('bundle.pem') }, expected()), /exactly one certificate/);
});

test('refuses a Node environment that could weaken or reroute TLS, and any non-loopback test dial', async () => {
  assert.doesNotThrow(() => assertTlsEnvironment({}, []));
  // The test runner passes Node's defaults, --tls-cipher-list among them: harmless, ciphers are explicit.
  assert.doesNotThrow(() => assertTlsEnvironment({}, process.execArgv));
  for (const env of [{ NODE_TLS_REJECT_UNAUTHORIZED: '0' }, { NODE_OPTIONS: '--import tsx --tls-keylog=/tmp/k' }, { NODE_OPTIONS: '--tls_keylog=/tmp/k' }, { NODE_OPTIONS: '"--openssl_config=/tmp/x.cnf"' }, { NODE_OPTIONS: '--insecure"_http_parser"' }, { NODE_OPTIONS: '"--use\\-env-proxy"' }, { OPENSSL_CONF: '/tmp/x.cnf' }, { NODE_USE_ENV_PROXY: '1' }, { SSLKEYLOGFILE: '/tmp/k' }]) {
    assert.throws(() => assertTlsEnvironment(env, []), /Refused/, JSON.stringify(env));
  }
  // Node reads `_` as `-` in option names; a config file or an inspector is refused too.
  for (const flag of ['--tls-keylog=/tmp/k', '--use-env-proxy', '--use_env_proxy', '--openssl-config=/tmp/x.cnf', '--openssl-legacy-provider', '--insecure-http-parser', '--insecure_http_parser', '--experimental-config-file=node.config.json', '--inspect', '--inspect-brk=0']) assert.throws(() => assertTlsEnvironment({}, [flag]), /Refused/, flag);
  // An active key log or inspector is caught in the process itself, however it was set (here flags the list check does not see).
  const runtime = (flag: string) => spawnSync(process.execPath, ['--import', 'tsx', flag, '--input-type=module', '-e', `import { assertTlsEnvironment } from ${JSON.stringify(new URL('../sdi-test/transport.ts', import.meta.url).href)}; try { assertTlsEnvironment({}, []); console.log('allowed'); } catch (error) { console.log(error.message); }`], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_OPTIONS: '' } });
  const keylog = runtime('--tls-keylog=/dev/null');
  assert.match(keylog.stdout, /a TLS key log is active/, keylog.stderr);
  const inspector = runtime('--inspect=127.0.0.1:0');
  assert.match(inspector.stdout, /inspector is active/, inspector.stderr);
  assert.throws(() => postSoap(testEndpoint(), tls, call(), { dial: { host: '10.0.0.1' as '127.0.0.1', port: 443 } }), /loopback/);
  await assert.rejects(transmit(testEndpoint(), tls, call(), { dial: { host: '10.0.0.1' as '127.0.0.1', port: 443 } }), /loopback/);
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

test('PA outcomes use only the notification path and correlate the synchronous SE before acceptance', async () => {
  seen.length = 0;
  const journal = Journal.open(file('pa.jsonl'));
  const name = `IT${TRANSMITTER.id}_PA2AT.xml.p7m`;
  // A synthetic document-signing leaf and its issuer, both confined to the loopback test.
  leaf('document', 'ca', '/CN=TEST document signer', 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\n');
  writeFileSync(file('sample.xml'), await paSample(name.slice(0, -4)), { mode: 0o600 });
  const sign = (id: string) => openssl(['cms', '-sign', '-binary', '-nodetach', '-cades', '-in', file('sample.xml'),
    '-signer', file(id + '.pem'), '-inkey', file(id + '.key'), '-certfile', file('ca.pem'), '-md', 'sha256', '-outform', 'DER']);
  for (const id of ['client', 'server']) await assert.rejects(checkSignedPa(name, sign(id)), /channel, TLS or CA/);
  const delivered = sign('document');
  const delivery = { ...paName(name), id: '99118', name, sha256: sha256(delivered) };
  const ready = { events: new Set<'MT' | 'RC'>(['MT', 'RC']), errors: [], delivered };
  await verifyPaDelivery(delivery, ready.delivered);
  await assert.rejects(verifyPaDelivery({ ...delivery, recipient: 'VRSPWJ' }, delivered), /route/);
  const options = { dial: { host: '127.0.0.1' as const, port: ports.server! } };
  const bad = await prepareOutcome(journal, delivery, ready, 'invalid');
  assert.throws(() => postSoap(testEndpoint(), tls, bad.call, options), /SOAPAction/);
  assert.throws(() => postNotificaEsito(tls, call(), options), /SOAPAction/);
  assert.throws(() => postNotificaEsito(tls, bad.call, { dial: { host: 'localhost' as '127.0.0.1', port: 443 } }), /loopback/);
  mode = 'rejectEC';
  const attempt = journal.reserve({ scenario: 'pa-invalid', invoice_sdi: delivery.id, file_name: bad.name, sha256: sha256(bad.content), bytes: bad.content.length, endpoint: TEST_ESITO_ENDPOINT, encoding: 'mtom' });
  const declined = await transmitOutcome(tls, bad, options);
  assert.equal(declined.result.outcome, 'refused');
  assert.equal(declined.result.scarto, 'EN00');
  assert.equal(declined.result.scarto_sha256, sha256(declined.rejection!));
  journal.record(attempt, declined.result);
  await assert.rejects(prepareOutcome(journal, delivery, ready, 'accept'), /WSR02/);
  writeFileSync(file('pa-99118-invalid-SE.xml'), declined.rejection!, { mode: 0o600 });
  const good = await prepareOutcome(journal, delivery, ready, 'accept');
  mode = 'acceptEC';
  const accepted = await transmitOutcome(tls, good, options);
  assert.equal(accepted.result.esito, 'ES01');
  assert.equal(accepted.result.outcome, 'accepted');
  for (const [i, request] of seen.entries()) {
    assert.equal(request.path, '/ricevi_notifica');
    assert.equal(request.protocol, 'TLSv1.2');
    assert.equal(request.headers.host, 'testservizi.fatturapa.it');
    assert.equal(request.headers.soapaction, `"${ESITO_ACTION}"`);
    assert.deepEqual([...parseMime(request.body, mediaType(String(request.headers['content-type']))).attachments.values()], [i ? good.content : bad.content]);
  }
  assert.equal(seen.length, 2);
  mode = 'ok';
  assert.equal((await transmitOutcome(tls, good, options)).result.outcome, 'unknown');
  assert.equal(seen.length, 3);
});
