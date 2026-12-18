#!/usr/bin/env node
/**
 * `npm run sdi:test-send`: the operator's SdICoop TEST sender (SdIRiceviFile over mutual TLS, MTOM).
 * Dry run unless `--send`: builds and validates the file, allocates a never-used name and prints the call.
 * TEST only (D-02: the operator's channel stays a TEST reference); never a production send.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { todayInRome } from '@openfatture/domain';
import { allocateFileName, fileNamePrefix, parseFileName } from '@openfatture/fatturapa';
import { assertPrivateDirectory, Journal, DEFAULT_JOURNAL, type ResultEntry } from './sdi-test/journal.js';
import { buildScenario, checkRecipient, DEFAULT_CUSTOMER_NAME, SCENARIOS, TEST_RECIPIENTS, TRANSMITTER, validateFile, type ScenarioId } from './sdi-test/scenarios.js';
import { buildRiceviFile, MAX_FILE_BYTES } from './sdi-test/soap.js';
import { assertTlsEnvironment, loadClientTls, testEndpoint, TEST_ENDPOINT, transmit } from './sdi-test/transport.js';

const USAGE = `Usage: npm run sdi:test-send -- (--scenario wst01|wst02|wst04 | --file <invoice.xml>) [options]
  npm run sdi:test-send -- pa --help    Separate optional FPA12 TEST flow with signed samples
  --scenario <id>      WST01 (ricevuta di scarto), WST02 (+ WSR01, ricevuta di consegna), WST04 (impossibilità di recapito)
  --recipient <code>   wst02/wst01 only: SOPMOOS (default), RNOLNNR or QMNKMMQ
  --customer-vat <n>   the registered Italian P.IVA of a consenting company as cessionario: required to --send
                       wst02/wst04 (SdI TEST checks it exists, 00305); without it the dry run uses a synthetic one
  --customer-name <s>  the cessionario's denomination (default: ${DEFAULT_CUSTOMER_NAME})
  --file <xml>         send a prepared FatturaPA file instead (refused when invalid, unless --allow-invalid);
                       CodiceDestinatario must be one of ${TEST_RECIPIENTS.join(', ')}, no PECDestinatario,
                       no processing instruction inside the root element (these hold even with --allow-invalid)
  --name <NomeFile>    the file name for --file (default: a new IT${TRANSMITTER.id}_xxxxx.xml)
  --inline             base64 inside the envelope instead of MTOM
  --out <dir>          also write the file, the SOAP envelope and the call summary there (a private, empty directory)
  --journal <path>     default ${DEFAULT_JOURNAL} (env OPENFATTURE_SDI_TEST_JOURNAL)
  --send               transmit; otherwise a dry run. Needs --cert, --key, --ca
                       (env OPENFATTURE_SDI_CLIENT_CERT, OPENFATTURE_SDI_CLIENT_KEY, OPENFATTURE_SDI_SERVER_CA)
  --endpoint <url>     only ${TEST_ENDPOINT} is accepted
Exit codes: 0 accepted (or a dry run), 1 any other outcome (not_sent included: see the advice printed), 2 refused before anything was sent.`;

async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'pa') return (await import('./sdi-test-pa.js')).runPa(argv.slice(1));
  const { values } = parseArgs({ args: argv, strict: true, options: {
    scenario: { type: 'string' }, recipient: { type: 'string' }, 'customer-vat': { type: 'string' }, 'customer-name': { type: 'string' }, file: { type: 'string' }, name: { type: 'string' },
    'allow-invalid': { type: 'boolean' }, inline: { type: 'boolean' }, out: { type: 'string' }, journal: { type: 'string' }, send: { type: 'boolean' },
    cert: { type: 'string' }, key: { type: 'string' }, ca: { type: 'string' }, endpoint: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(USAGE); return 0; }
  if (!values.scenario === !values.file) throw new Error(`Give exactly one of --scenario and --file\n${USAGE}`);
  const scenario = values.scenario as ScenarioId | undefined;
  if (scenario && !Object.hasOwn(SCENARIOS, scenario)) throw new Error(`Unknown scenario ${scenario}\n${USAGE}`);
  if (values.name && !values.file) throw new Error('--name applies to --file only');
  // Every refusal happens before a socket opens, in the dry run too.
  const endpoint = testEndpoint(values.endpoint ?? TEST_ENDPOINT);
  const journal = Journal.open(values.journal ?? process.env.OPENFATTURE_SDI_TEST_JOURNAL ?? DEFAULT_JOURNAL);
  const used = (name: string) => journal.used(name);
  const today = todayInRome();

  const prefix = fileNamePrefix(TRANSMITTER);
  let fileName: string;
  if (values.name) {
    const parsed = parseFileName(values.name);
    if (!parsed.valid || parsed.extension !== 'xml' || `${parsed.country}${parsed.id}` !== prefix) throw new Error(`--name must be ${prefix}_<1-5 letters or digits>.xml`);
    if (used(values.name)) throw new Error(`Refused: ${values.name} was already used (SdI would reject it with 00002)`);
    fileName = values.name;
  } else {
    // The journal is the registry: a candidate is free when no attempt used it (the guard key is case-folded).
    fileName = (await allocateFileName({ transmitter: TRANSMITTER, registry: { reserve: async key => !used(`${prefix}_${key.slice(key.lastIndexOf('#') + 1)}.xml`) } })).file_name;
  }
  const progressivo = fileName.slice(prefix.length + 1, -'.xml'.length);

  let xml: Buffer, recipient: string, label: string, valid: boolean, issues: string[], syntheticCustomer = false, customerName: string | undefined;
  if (scenario) {
    const built = await buildScenario(scenario, { fileName, progressivo, recipient: values.recipient, customerVat: values['customer-vat'], customerName: values['customer-name'], today, used });
    ({ xml, recipient, syntheticCustomer, customerName } = built);
    label = `${SCENARIOS[scenario].test} (${scenario})`; valid = built.report.valid; issues = built.report.issues.map(issue => issue.code);
  } else {
    if (values.recipient || values['customer-vat'] || values['customer-name']) throw new Error('--recipient, --customer-vat and --customer-name apply to --scenario only');
    xml = readFileSync(values.file!);
    if (xml.length === 0 || xml.length > MAX_FILE_BYTES) throw new Error('The file must be 1 byte to 5 MB (5,000,000 bytes)');
    // Recipient and processing-instruction refusals hold even with --allow-invalid.
    recipient = await checkRecipient(xml);
    const report = await validateFile(xml, fileName, today, used);
    valid = report.valid; issues = report.issues.map(issue => issue.code); label = 'prepared file (--file)';
    if (!valid && !values['allow-invalid']) throw new Error(`Refused: the file fails validation ${JSON.stringify(issues)} (add --allow-invalid to send it anyway)`);
  }
  // WST02/WSR01 and WST04 need a delivered (or undeliverable) file, not a scarto: a synthetic P.IVA is never registered.
  const needsRegisteredCustomer = syntheticCustomer && scenario !== 'wst01';
  const call = buildRiceviFile(fileName, xml, values.inline ? 'inline' : 'mtom');
  const sha256 = createHash('sha256').update(xml).digest('hex');
  const summary = { mode: values.send ? 'SEND' : 'DRY RUN', test: label, file_name: fileName, sha256, bytes: xml.length, recipient_code: recipient, ...(scenario ? { synthetic_customer: syntheticCustomer, customer_name: customerName } : {}), validation: { valid, issues }, endpoint: endpoint.href, call: call.summary, expected: scenario ? SCENARIOS[scenario] : null };
  if (values.out) writePrivateFiles(values.out, [[fileName, xml], [`${fileName}.envelope.xml`, call.envelope], [`${fileName}.call.json`, `${JSON.stringify(summary, null, 2)}\n`]]);
  console.log(JSON.stringify(summary, null, 2));
  if (values['customer-name'] !== undefined && customerName !== values['customer-name'].trim()) console.log(`Note: the cessionario's name is written as "${customerName}" (FatturaPA text is Latin-1).`);
  if (needsRegisteredCustomer) console.log(`The cessionario is synthetic, which is enough for a dry run. The real send needs --customer-vat <the registered partita IVA of a consenting company> (optionally --customer-name): with a synthetic one SdI TEST answers 00305, not the ${SCENARIOS[scenario!].test} notification.`);
  if (!values.send) { console.log('DRY RUN: nothing was sent and the journal is unchanged. Add --send to transmit to SdI TEST.'); return 0; }
  if (needsRegisteredCustomer) throw new Error(`Refused: ${scenario} needs a registered cessionario (--customer-vat); with the synthetic one SdI TEST answers 00305, not the test's notification`);
  assertTlsEnvironment();

  const env = process.env;
  const paths = { cert: values.cert ?? env.OPENFATTURE_SDI_CLIENT_CERT, key: values.key ?? env.OPENFATTURE_SDI_CLIENT_KEY, ca: values.ca ?? env.OPENFATTURE_SDI_SERVER_CA };
  if (!paths.cert || !paths.key || !paths.ca) throw new Error('--send needs --cert, --key and --ca (or their environment variables)');
  const tls = loadClientTls(paths as { cert: string; key: string; ca: string }, { commonName: `SDI-${TRANSMITTER.id}` });
  console.log(`Client certificate ${tls.subject}, valid until ${tls.validTo}`);
  const id = journal.reserve({ scenario: scenario ?? 'file', file_name: fileName, sha256, bytes: xml.length, recipient_code: recipient, endpoint: endpoint.href, encoding: call.summary.encoding });
  const result = await transmit(endpoint, tls, call);
  console.log(JSON.stringify({ file_name: fileName, ...result }, null, 2));
  journal.record(id, result);
  if (result.outcome === 'accepted') {
    console.log(`SdI TEST took the file. Next: npm run sdi:test-inbox (expect ${scenario ? SCENARIOS[scenario].inbox : 'the notification'}), then the portal's Avanzamento page.`);
    return 0;
  }
  console.error(`${guidance(result)} The name ${fileName} stays spent; nothing is retried.`);
  return 1;
}

/** What the operator does next, per outcome (the guide's list, in the terminal). */
function guidance(result: ResultEntry): string {
  const flussi = 'SdI may have the file: check the portal (Flussi) before sending again.';
  switch (result.outcome) {
    case 'refused': return result.errore?.startsWith('EI02') ? 'SdI TEST is not available (EI02): try again later.' : result.errore?.startsWith('EI03') ? 'SdI says the user is not enabled (EI03): check the channel in the Sistema di Accreditamento.' : 'SdI found the file empty (EI01).';
    case 'not_sent': return 'Nothing reached SdI: the connection or the TLS handshake failed (see the error). Fix the cause and run again.';
    case 'fault': return `SdIRiceviFile defines no SOAP fault, so it came from the SOAP stack or a proxy. ${flussi}`;
    case 'http_error': return `The answer is not a SOAP answer. ${flussi}`;
    default: return `The outcome is unknown. ${flussi}`;
  }
}

/** --out: a directory of the caller's that only they can write; files are created 0600 and never overwritten or followed. */
function writePrivateFiles(directory: string, files: ReadonlyArray<readonly [string, string | Buffer]>): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPrivateDirectory(directory, '--out');
  for (const [name] of files) if (present(path.join(directory, name))) throw new Error(`Refused: ${name} already exists in --out; use an empty directory`);
  for (const [name, data] of files) {
    const fd = openSync(path.join(directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, data); } finally { closeSync(fd); }
  }
}
const present = (file: string) => { try { lstatSync(file); return true; } catch { return false; } };

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
