/** Optional FatturaPA tests. Entry point is npm run sdi:test-send -- pa --help. */
import { constants, closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { awsS3Reader, INBOX } from './sdi-test/inbox.js';
import { assertPrivateDirectory, DEFAULT_JOURNAL, Journal } from './sdi-test/journal.js';
import { checkSignedPa, newPaName, paSample, PA_CASES, privateSignedFile, sha256, type PaCase } from './sdi-test/pa.js';
import { prepareOutcome, transmitOutcome } from './sdi-test/pa-esito.js';
import { paCallbacks, paReport, rejectionPath, submission, verifyPaDelivery } from './sdi-test/pa-receipts.js';
import { TRANSMITTER } from './sdi-test/scenarios.js';
import { buildRiceviFile } from './sdi-test/soap.js';
import { assertTlsEnvironment, loadClientTls, testEndpoint, TEST_ENDPOINT, TEST_ESITO_ENDPOINT, transmit } from './sdi-test/transport.js';

const HELP = `Optional SdICoop TEST only. Use npm run sdi:test-send -- pa followed by one operation
  --prepare <new private directory>     Write PA2, PA3 and PA4 XML samples. Never signs.
  --signed <file.xml.p7m> [--send]      Check one signed sample or transmit it once.
  --id <SdI ID> [--profile <AWS>]       Read matching TEST callbacks and list pending events.
  --id <PA2 ID> --outcome invalid|accept [--profile <AWS>] [--send]
      Send the WSR02 invalid response first. Only after ES00/EN00, send accept.
      Never respond to PA3. Both deadline callbacks and the PA4 attestation are asynchronous.
  --journal <file>                     Same operator journal as sdi:test-send.
  --send needs --cert, --key, --ca or the same OPENFATTURE_SDI_* variables as sdi:test-send.
All transmissions are dry runs by default. Never upload signing keys. Check Avanzamento separately.`;

function writeNew(file: string, data: Buffer) {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
}

export async function runPa(args: string[]): Promise<number> {
  const { values: v } = parseArgs({ args, strict: true, options: {
    prepare: { type: 'string' }, signed: { type: 'string' }, id: { type: 'string' }, outcome: { type: 'string' },
    profile: { type: 'string' }, journal: { type: 'string' }, send: { type: 'boolean' }, cert: { type: 'string' },
    key: { type: 'string' }, ca: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (v.help) { console.log(HELP); return 0; }
  if ([v.prepare, v.signed, v.id].filter(value => value !== undefined).length !== 1 || (!v.prepare && !v.signed && !v.id) ||
      (!v.id && (v.profile !== undefined || v.outcome !== undefined)) ||
      (v.outcome !== undefined && v.outcome !== 'invalid' && v.outcome !== 'accept') ||
      (v.send && !v.signed && !v.outcome)) throw new Error(HELP);
  const journal = Journal.open(v.journal ?? process.env.OPENFATTURE_SDI_TEST_JOURNAL ?? DEFAULT_JOURNAL);
  const tls = () => {
    const cert = v.cert ?? process.env.OPENFATTURE_SDI_CLIENT_CERT;
    const key = v.key ?? process.env.OPENFATTURE_SDI_CLIENT_KEY;
    const ca = v.ca ?? process.env.OPENFATTURE_SDI_SERVER_CA;
    if (!cert || !key || !ca) throw new Error('Sending needs the SdICoop TEST client certificate, key and server CA');
    return loadClientTls({ cert, key, ca }, { commonName: `SDI-${TRANSMITTER.id}` });
  };

  if (v.prepare) {
    const samples = [];
    for (const scenario of Object.keys(PA_CASES) as PaCase[]) {
      const name = newPaName(scenario, journal);
      samples.push({ scenario, name, xml: await paSample(name) });
    }
    mkdirSync(v.prepare, { mode: 0o700 });
    assertPrivateDirectory(v.prepare, '--prepare');
    for (const { scenario, name, xml } of samples) {
      writeNew(path.join(v.prepare, name), xml);
      console.log(JSON.stringify({ case: scenario, file: name, xmlSha256: sha256(xml), recipient: PA_CASES[scenario] }));
    }
    console.log('TEST files only. Have an authorized signer review and sign each XML separately in attached CAdES format.');
    return 0;
  }
  const mode = v.send ? 'SEND' : 'DRY RUN';
  if (v.signed) {
    assertTlsEnvironment();
    const name = path.basename(v.signed);
    if (journal.used(name) || journal.used(name.replace(/\.p7m$/, ''))) throw new Error('PA TEST file name already used. Check Flussi.');
    const bytes = privateSignedFile(v.signed);
    const checked = await checkSignedPa(name, bytes);
    const call = buildRiceviFile(name, bytes);
    console.log(JSON.stringify({ mode, ...checked, endpoint: TEST_ENDPOINT, signerTrust: 'not assessed' }));
    if (!v.send) return 0;
    if (checked.selfSigned) throw new Error('Self-signed test fixtures are offline only');
    const client = tls();
    const attempt = journal.reserve({ scenario: checked.scenario, file_name: name, sha256: checked.sha256, bytes: bytes.length,
      recipient_code: checked.recipient, endpoint: TEST_ENDPOINT, encoding: call.summary.encoding });
    const result = await transmit(testEndpoint(), client, call);
    journal.record(attempt, result);
    console.log(JSON.stringify({ outcome: result.outcome, id: result.identificativo_sdi, http: result.http_status, error: result.errore }));
    if (result.outcome !== 'accepted') { console.error('Check Flussi. Nothing was retried.'); return 1; }
    console.log('SdI took the TEST file. Inspect its callbacks with pa --id and check the portal.');
    return 0;
  }

  const invoice = submission(journal, v.id!);
  const observed = await paCallbacks(awsS3Reader({ ...INBOX, profile: v.profile }), invoice);
  if (!v.outcome) {
    const report = paReport(journal, invoice, observed);
    console.log(JSON.stringify(report));
    return report.unexpected.length || report.errors.length ? 1 : 0;
  }
  const ec = await prepareOutcome(journal, invoice, observed, v.outcome);
  await verifyPaDelivery(invoice, observed.delivered);
  console.log(JSON.stringify({ mode, id: invoice.id, action: ec.action, endpoint: TEST_ESITO_ENDPOINT, sha256: sha256(ec.content) }));
  if (!v.send) return 0;
  assertTlsEnvironment();
  const client = tls();
  const receipt = rejectionPath(journal, invoice, ec.action);
  if (existsSync(receipt)) throw new Error('PA response evidence already exists. Check Flussi.');
  const attempt = journal.reserve({ scenario: 'pa-' + ec.action, invoice_sdi: invoice.id, file_name: ec.name, sha256: sha256(ec.content),
    bytes: ec.content.length, endpoint: TEST_ESITO_ENDPOINT, encoding: ec.call.summary.encoding });
  const { result, rejection } = await transmitOutcome(client, ec);
  if (rejection) writeNew(receipt, rejection);
  journal.record(attempt, result);
  console.log(JSON.stringify({ id: invoice.id, http: result.http_status, outcome: result.outcome, esito: result.esito, scarto: result.scarto }));
  if (ec.action === 'invalid' ? result.esito === 'ES00' && result.scarto === 'EN00' : result.esito === 'ES01') return 0;
  console.error('Unexpected PA outcome. Check Flussi. Nothing was retried.');
  return 1;
}
