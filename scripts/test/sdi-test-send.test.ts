import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { mediaType, parseMime } from '../../apps/sdi-gateway/src/mime.js';
import { readInbox, type S3Reader } from '../sdi-test/inbox.js';
import { DAILY_LIMIT, Journal } from '../sdi-test/journal.js';
import { buildScenario, checkRecipient, RULES_HORIZON } from '../sdi-test/scenarios.js';
import { buildRiceviFile, hasLateProcessingInstruction, isXsdDateTime, parseRiceviFileResponse, printable, RICEVI_FILE_ACTION, TYPES_NS } from '../sdi-test/soap.js';

const ROOT = new URL('../../', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`tests/integration/fixtures/${name}`, ROOT));
const temp = () => mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-sender-'));

test('the request follows the pinned SdIRiceviFile WSDL and XSD', () => {
  const wsdl = readFileSync(new URL('apps/sdi-gateway/references/SdIRiceviFile_v1.0.wsdl', ROOT), 'utf8');
  const xsd = readFileSync(new URL('apps/sdi-gateway/references/TrasmissioneTypes_v1.0.xsd', ROOT), 'utf8');
  assert.match(wsdl, new RegExp(`soapAction="${RICEVI_FILE_ACTION}"`));
  assert.match(wsdl, /<wsdl:part name="parametersIn" element="types:fileSdIAccoglienza" \/>/);
  assert.match(xsd, /<xsd:element name="fileSdIAccoglienza" type="types:fileSdIBase_Type"\/>/);
  assert.match(xsd, new RegExp(`targetNamespace="${TYPES_NS}"`));
  const file = Buffer.from([0x3c, 0x00, 0xff, 0x0d, 0x0a, 0x2d, 0x2d]);
  const call = buildRiceviFile('IT18689351007_abcde.xml', file, 'mtom', 'ab'.repeat(24));
  assert.equal(call.headers.SOAPAction, `"${RICEVI_FILE_ACTION}"`);
  const mime = parseMime(call.body, mediaType(call.headers['Content-Type']!));
  assert.equal(mime.root.toString(), call.envelope);
  assert.match(call.envelope, /<ns2:fileSdIAccoglienza xmlns:ns2="http:\/\/www\.fatturapa\.gov\.it\/sdi\/ws\/trasmissione\/v1\.0\/types"><NomeFile>IT18689351007_abcde\.xml<\/NomeFile><File><xop:Include xmlns:xop="http:\/\/www\.w3\.org\/2004\/08\/xop\/include" href="cid:1\.(ab)+@openfatture\.com"\/><\/File><\/ns2:fileSdIAccoglienza>/);
  assert.deepEqual([...mime.attachments.entries()], [[`1.${'ab'.repeat(24)}@openfatture.com`, file]]);
  const inline = buildRiceviFile('IT18689351007_abcde.xml', file, 'inline');
  assert.equal(inline.headers['Content-Type'], 'text/xml; charset=UTF-8');
  assert.ok(inline.envelope.includes(`<File>${file.toString('base64')}</File>`));
  assert.throws(() => buildRiceviFile('IT18689351007_abcde.xml', Buffer.alloc(0)), /EI01/);
  assert.throws(() => buildRiceviFile('IT18689351007_abcde.xml', Buffer.alloc(5_000_001)), /5 MB \(5,000,000 bytes\)/);
  assert.doesNotThrow(() => buildRiceviFile('IT18689351007_abcde.xml', Buffer.alloc(5_000_000, 32), 'inline'));
  assert.throws(() => buildRiceviFile('../etc.xml', file), /nomeFile_Type/);
  assert.throws(() => buildRiceviFile('IT18689351007_abcde.xml', Buffer.from(`x--MIMEBoundary_${'ab'.repeat(24)}`), 'mtom', 'ab'.repeat(24)), /collides/);
});

test('reads rispostaSdIRiceviFile and faults, plain or MTOM, and refuses anything off contract', async () => {
  const accepted = { kind: 'response', identificativoSdI: '4157512', dataOraRicezione: '2026-12-07T21:15:30.123+01:00' };
  assert.deepEqual(await parseRiceviFileResponse('text/xml; charset=UTF-8', fixture('sdi-ricevi-file-risposta.xml')), accepted);
  const boundary = 'MIMEBoundary_0123456789abcdef';
  const mtom = Buffer.concat([Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/xop+xml; charset=UTF-8; type="text/xml"\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <0.x@apache.org>\r\n\r\n`), fixture('sdi-ricevi-file-risposta.xml'), Buffer.from(`\r\n--${boundary}--`)]);
  assert.deepEqual(await parseRiceviFileResponse(`multipart/related; boundary=${boundary}; type="application/xop+xml"; start="<0.x@apache.org>"; start-info="text/xml"`, mtom), accepted);
  assert.deepEqual(await parseRiceviFileResponse('text/xml', fixture('sdi-ricevi-file-risposta-ei02.xml')), { ...accepted, identificativoSdI: '0', dataOraRicezione: '2026-12-07T21:16:02.000+01:00', errore: 'EI02' });
  assert.deepEqual(await parseRiceviFileResponse('text/xml', fixture('sdi-ricevi-file-fault.xml')), { kind: 'fault', faultcode: 'soapenv:Server', faultstring: 'Synthetic fault for tests' });
  const qualified = fixture('sdi-ricevi-file-fault.xml').toString().replace(/<(\/?)faultstring>/g, '<$1soapenv:faultstring>');
  assert.equal((await parseRiceviFileResponse('text/xml', Buffer.from(qualified)) as { faultstring: string }).faultstring, 'Synthetic fault for tests');
  const good = fixture('sdi-ricevi-file-risposta.xml').toString();
  // xsd:integer in canonical form, as the gateway stores it.
  assert.equal((await parseRiceviFileResponse('text/xml', Buffer.from(good.replace('4157512', '+0004157512'))) as { identificativoSdI: string }).identificativoSdI, '4157512');
  assert.equal(isXsdDateTime('2028-02-29T23:59:59.5-14:00'), true);
  for (const bad of ['2026-13-07T10:00:00Z', '2026-02-29T10:00:00Z', '2026-12-07T24:00:00Z', '2026-12-07T10:60:00Z', '2026-12-07T10:00:00+15:00']) assert.equal(isXsdDateTime(bad), false, bad);
  // A processing instruction would hide what follows it from the tree reader (an EI02 read as accepted): refused.
  assert.equal(hasLateProcessingInstruction(Buffer.from('<?xml version="1.0"?><a/>')), false);
  // A prolog PI is a sibling of the root (the reader is not affected); inside the root it is refused.
  assert.equal(hasLateProcessingInstruction(Buffer.from('<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="fatturaPA_v1.2.1.xsl"?><!-- <b> --><a/>')), false);
  assert.equal(hasLateProcessingInstruction(Buffer.from('<?xml version="1.0"?><a><b>1</b><?pi x?><c/></a>')), true);
  assert.equal(hasLateProcessingInstruction(Buffer.from('\ufeff<?xml version="1.0"?><a><?pi x?></a>', 'utf16le')), true);
  // Whatever the root's name: a non-Latin-1 first character in UTF-16 (no BOM) still starts the search, also one whose
  // low byte is '?' (U+4E3F) or whose code unit holds a NUL (U+3F00); UTF-16BE, UCS-4 and undecodable UTF-16 too.
  for (const name of ['中:a', '\u4e3f', '\u3f00']) assert.equal(hasLateProcessingInstruction(Buffer.from(`<${name} xmlns:中="urn:x"><?pi x?></${name}>`, 'utf16le')), true, name);
  assert.equal(hasLateProcessingInstruction(Buffer.from('<\u4e3f/>', 'utf16le')), false);
  assert.equal(hasLateProcessingInstruction(Buffer.from('<a><?pi x?></a>', 'utf16le').swap16()), true);
  assert.equal(hasLateProcessingInstruction(Buffer.from('<\u0000\u0000\u0000a\u0000\u0000\u0000/\u0000\u0000\u0000>\u0000\u0000\u0000', 'latin1')), true);
  assert.equal(hasLateProcessingInstruction(Buffer.from([0x3c, 0x00, 0x61, 0x00, 0x00, 0xd8, 0x3e, 0x00])), true);
  // UTF-32 that the UTF-16 branches would decode (3412 order, UTF-32LE with BOM) holds NULs: refused.
  assert.equal(hasLateProcessingInstruction(Buffer.from([0x00, 0x3c, 0x00, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x3e, 0x00, 0x00])), true);
  assert.equal(hasLateProcessingInstruction(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x3c, 0x00, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x3e, 0x00, 0x00, 0x00])), true);
  assert.equal(printable('ok\u009b2J\u001b[31m\nx'), 'ok?2J?[31m?x');
  for (const [contentType, body] of [
    ['text/html', good], ['text/xml', ''], ['text/xml', good.replace(TYPES_NS, 'urn:other')], ['text/xml', good.replace('</DataOraRicezione>', '</DataOraRicezione><Errore>EI09</Errore>')],
    ['text/xml', good.replace('4157512', '1234567890123')], ['text/xml', good.replace('2026-12-07T21:15:30.123+01:00', 'ieri')], ['text/xml', good.replace('</DataOraRicezione>', '</DataOraRicezione><Errore>EI01</Errore><Extra/>')],
    ['text/xml', `<!DOCTYPE x [<!ENTITY e "x">]>${good.slice(good.indexOf('?>') + 2)}`], ['text/xml', good.replace('<IdentificativoSdI>', '<ns2:IdentificativoSdI>').replace('</IdentificativoSdI>', '</ns2:IdentificativoSdI>')],
    ['multipart/related; boundary=b; type="text/xml"', good], ['text/xml', Buffer.alloc(1024 * 1024 + 1, 32).toString()],
    ['text/xml', good.replace('</DataOraRicezione>', '</DataOraRicezione><?pi x?><Errore>EI02</Errore>')], ['text/xml', good.replace('2026-12-07T21:15:30.123+01:00', '2026-13-45T99:99:99')],
  ] as const) await assert.rejects(parseRiceviFileResponse(contentType, Buffer.from(body)), contentType);
});

test('the journal burns every attempted name, case-insensitively, and refuses unsafe files', () => {
  const dir = temp(); const file = path.join(dir, 'nested', 'journal.jsonl');
  const journal = Journal.open(file);
  const entry = { scenario: 'wst02', file_name: 'IT18689351007_abcde.xml', sha256: 'f'.repeat(64), bytes: 10, endpoint: 'https://testservizi.fatturapa.it/ricevi_file', encoding: 'mtom' };
  const id = journal.reserve(entry);
  journal.record(id, { outcome: 'accepted', identificativo_sdi: '1', data_ora_ricezione: '2026-12-07T00:00:00Z' });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.throws(() => Journal.open(file).reserve(entry), /already used.*00002/);
  assert.throws(() => Journal.open(file).reserve({ ...entry, file_name: 'IT18689351007_ABCDE.xml' }), /already used/);
  assert.equal(Journal.open(file).lines().length, 2);
  assert.ok(!readFileSync(file, 'utf8').includes('<'), 'no XML in the journal');
  // Two runs that both passed the check: only the first line for the name may send.
  const racing = Journal.open(file);
  Object.defineProperty(racing, 'used', { value: () => false });
  assert.throws(() => racing.reserve({ ...entry, file_name: 'IT18689351007_zzzzz.xml' }) && racing.reserve({ ...entry, file_name: 'IT18689351007_zzzzz.xml' }), /concurrently/);
  appendFileSync(file, 'not json\n');
  assert.throws(() => Journal.open(file).lines(), /line 5/);
  const link = path.join(dir, 'link.jsonl'); symlinkSync(file, link);
  assert.throws(() => Journal.open(link), /regular file/);
  chmodSync(file, 0o644);
  assert.throws(() => Journal.open(file), /chmod 600/);
  chmodSync(file, 0o600);
  // Whoever can write the directory can delete the registry and free burned names.
  chmodSync(path.dirname(file), 0o770);
  assert.throws(() => Journal.open(file), /chmod 700/);
  chmodSync(path.dirname(file), 0o700);
  const shared = path.join(dir, 'shared'); mkdirSync(shared, { mode: 0o777 }); chmodSync(shared, 0o1777);
  assert.throws(() => Journal.open(path.join(shared, 'journal.jsonl')), /chmod 700/);
  const full = path.join(dir, 'full.jsonl');
  const at = new Date().toISOString();
  writeFileSync(full, Array.from({ length: DAILY_LIMIT }, (_, index) => JSON.stringify({ v: 1, id: `x${index}`, at, type: 'attempt', file_name: `IT18689351007_${index}.xml` })).join('\n') + '\n', { mode: 0o600 });
  assert.throws(() => Journal.open(full).reserve(entry), /daily limit/);
});

test('scenarios come from the real engine with the verdict each test needs', async () => {
  const today = '2026-12-07';
  const options = { fileName: 'IT18689351007_tEstA.xml', progressivo: 'tEstA', today } as const;
  const wst02 = await buildScenario('wst02', { ...options, recipient: 'RNOLNNR' });
  const xml = wst02.xml.toString();
  for (const text of ['<IdCodice>18689351007</IdCodice>', '<CodiceDestinatario>RNOLNNR</CodiceDestinatario>', '<FormatoTrasmissione>FPR12</FormatoTrasmissione>', '<Numero>TEST-tEstA-2026</Numero>', '<ProgressivoInvio>TtEstA2026</ProgressivoInvio>', '<Data>2026-12-06</Data>', 'DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI', '<NumeroREA>1800220</NumeroREA>', '<CapitaleSociale>212500.00</CapitaleSociale>', '<SocioUnico>SM</SocioUnico>', '<StatoLiquidazione>LN</StatoLiquidazione>', '<RegimeFiscale>RF01</RegimeFiscale>', '<Denominazione>Cliente di prova S.r.l.</Denominazione>']) assert.ok(xml.includes(text), text);
  assert.ok(!xml.includes('example.invalid'));
  assert.equal(wst02.report.valid, true);
  assert.equal(wst02.syntheticCustomer, true);
  assert.equal(await checkRecipient(wst02.xml), 'RNOLNNR');
  // The owner's cessionario: a checksum-valid, non-synthetic number (the repository's example, not a registered one) and an optional name.
  const named = await buildScenario('wst02', { ...options, customerVat: '12345678903', customerName: 'Società di prova à S.p.A.' });
  assert.equal(named.syntheticCustomer, false);
  assert.equal(named.customerName, 'Società di prova à S.p.A.');
  assert.ok(named.xml.toString().includes('<IdCodice>12345678903</IdCodice>') && named.xml.toString().includes('<Denominazione>Società di prova à S.p.A.</Denominazione>'));
  // FatturaPA text is Latin-1: the name is adapted, and the file says so.
  assert.equal((await buildScenario('wst02', { ...options, customerVat: '12345678903', customerName: 'Società “Prova” – Ž S.r.l.' })).customerName, 'Società "Prova" - Z S.r.l.');
  await assert.rejects(buildScenario('wst02', { ...options, customerVat: '12345678904' }), /--customer-vat is not a valid/);
  await assert.rejects(buildScenario('wst02', { ...options, customerVat: '12345678903', customerName: 'x'.repeat(81) }), /--customer-name/);
  await assert.rejects(buildScenario('wst04', { ...options, customerVat: '18689351007' }), /own partita IVA.*00471/);
  // Past the rule packs' horizon the refusal names it.
  assert.equal(RULES_HORIZON, '2027-12-31');
  await assert.rejects(buildScenario('wst01', { ...options, today: '2027-12-30' }), /dated 2028-01-01, after 2027-12-31/);
  assert.equal((await buildScenario('wst02', { ...options, today: '2028-01-01' })).date, '2027-12-31');
  const wst04 = await buildScenario('wst04', options);
  assert.equal(wst04.recipient, 'XS00001');
  assert.equal(wst04.report.valid, true);
  const wst01 = await buildScenario('wst01', options);
  assert.equal(wst01.date, '2026-12-09');
  // On 31 December the valid files are dated the 30th (year of the date) and WST01 lands in the new year.
  assert.equal((await buildScenario('wst01', { ...options, today: '2026-12-31' })).number, 'TEST-tEstA-2027');
  assert.deepEqual(wst01.report.issues.map(issue => issue.code), ['00403']);
  assert.ok(wst01.report.schemas.every(schema => schema.valid));
  await assert.rejects(buildScenario('wst02', { ...options, recipient: 'ABC1234' }), /SOPMOOS/);
  await assert.rejects(buildScenario('wst04', { ...options, recipient: 'SOPMOOS' }), /XS00001/);
  await assert.rejects(buildScenario('wst02', { ...options, used: () => true }), /00002/);
});

const cli = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/sdi-test-send.ts', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000 });

test('the CLI dry run sends nothing, and every refusal comes before a socket or a journal line', () => {
  const dir = temp(); const journal = path.join(dir, 'journal.jsonl');
  const dry = cli(['--scenario', 'wst04', '--journal', journal, '--endpoint', 'https://testservizi.fatturapa.it/ricevi_file']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /"mode": "DRY RUN"[\s\S]*"recipient_code": "XS00001"[\s\S]*DRY RUN: nothing was sent/);
  assert.equal(existsSync(journal), false);
  // The dry run needs no customer; it says what the real send of WST02/WST04 needs.
  const dry02 = cli(['--scenario', 'wst02', '--journal', journal, '--customer-name', 'Prova S.r.l.']);
  assert.equal(dry02.status, 0, dry02.stderr);
  assert.match(dry02.stdout, /"synthetic_customer": true[\s\S]*enough for a dry run\. The real send needs --customer-vat[\s\S]*DRY RUN: nothing was sent/);
  const production = cli(['--scenario', 'wst02', '--journal', journal, '--send', '--endpoint', 'https://servizi.fatturapa.it/ricevi_file']);
  assert.equal(production.status, 2);
  assert.match(production.stderr, /PRODUCTION/);
  const synthetic = cli(['--scenario', 'wst02', '--journal', journal, '--send']);
  assert.equal(synthetic.status, 2);
  assert.match(synthetic.stderr, /needs a registered cessionario \(--customer-vat\).*00305/);
  const insecure = cli(['--scenario', 'wst01', '--journal', journal, '--send'], { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  assert.equal(insecure.status, 2);
  assert.match(insecure.stderr, /NODE_TLS_REJECT_UNAUTHORIZED is set/);
  const noTls = cli(['--scenario', 'wst01', '--journal', journal, '--send'], { OPENFATTURE_SDI_CLIENT_CERT: '', OPENFATTURE_SDI_CLIENT_KEY: '', OPENFATTURE_SDI_SERVER_CA: '' });
  assert.equal(noTls.status, 2);
  assert.match(noTls.stderr, /needs --cert, --key and --ca/);
  assert.equal(existsSync(journal), false);
  writeFileSync(journal, `${JSON.stringify({ v: 1, id: 'a', at: new Date().toISOString(), type: 'attempt', file_name: 'IT18689351007_used1.xml' })}\n`, { mode: 0o600 });
  const reused = cli(['--file', 'tests/integration/fixtures/draft-invoice-synthetic.xml', '--name', 'IT18689351007_USED1.xml', '--journal', journal]);
  assert.equal(reused.status, 2);
  assert.match(reused.stderr, /already used/);
  // A prepared file goes only to the channel's test codes, never to a PEC or a third party's code.
  const elsewhere = cli(['--file', 'tests/integration/fixtures/draft-invoice-synthetic.xml', '--journal', journal]);
  assert.equal(elsewhere.status, 2);
  assert.match(elsewhere.stderr, /CodiceDestinatario must be one of SOPMOOS/);
  const customerOnFile = cli(['--file', 'tests/integration/fixtures/draft-invoice-synthetic.xml', '--customer-name', 'Prova S.r.l.', '--journal', journal]);
  assert.equal(customerOnFile.status, 2);
  assert.match(customerOnFile.stderr, /apply to --scenario only/);
  const draft = readFileSync(new URL('tests/integration/fixtures/draft-invoice-synthetic.xml', ROOT), 'utf8');
  writeFileSync(path.join(dir, 'pec.xml'), draft.replace('<CodiceDestinatario>0000000</CodiceDestinatario>', '<CodiceDestinatario>SOPMOOS</CodiceDestinatario><PECDestinatario>terzi@example.invalid</PECDestinatario>'));
  const pec = cli(['--file', path.join(dir, 'pec.xml'), '--journal', journal]);
  assert.equal(pec.status, 2);
  assert.match(pec.stderr, /PECDestinatario/);
  // A processing instruction inside the root could hide a PEC from the reader (#35): refused even with --allow-invalid.
  writeFileSync(path.join(dir, 'pi.xml'), draft.replace('<CodiceDestinatario>0000000</CodiceDestinatario>', '<CodiceDestinatario>SOPMOOS</CodiceDestinatario><?x?><PECDestinatario>terzi@example.invalid</PECDestinatario>'));
  const pi = cli(['--file', path.join(dir, 'pi.xml'), '--allow-invalid', '--journal', journal]);
  assert.equal(pi.status, 2);
  assert.match(pi.stderr, /processing instruction inside its root/);
  // A prolog stylesheet PI is harmless; --out creates a private directory and 0600 files, and never overwrites one.
  const prolog = path.join(dir, 'prolog.xml');
  writeFileSync(prolog, draft.replace('<CodiceDestinatario>0000000</CodiceDestinatario>', '<CodiceDestinatario>SOPMOOS</CodiceDestinatario>').replace('?>\n', '?>\n<?xml-stylesheet type="text/xsl" href="fatturaPA_v1.2.1.xsl"?>\n'));
  const out = path.join(dir, 'out', 'nested');
  const outArgs = ['--file', prolog, '--allow-invalid', '--name', 'IT18689351007_out01.xml', '--out', out, '--journal', journal];
  const written = cli(outArgs);
  assert.equal(written.status, 0, written.stderr);
  for (const name of ['IT18689351007_out01.xml', 'IT18689351007_out01.xml.envelope.xml', 'IT18689351007_out01.xml.call.json']) assert.equal(statSync(path.join(out, name)).mode & 0o777, 0o600, name);
  assert.equal(statSync(out).mode & 0o777, 0o700);
  const again = cli(outArgs);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already exists in --out/);
  const shared = path.join(dir, 'shared-out'); mkdirSync(shared); chmodSync(shared, 0o777);
  const sharedOut = cli([...outArgs.slice(0, -4), '--out', shared, '--journal', journal]);
  assert.equal(sharedOut.status, 2);
  assert.match(sharedOut.stderr, /--out directory must be .*chmod 700/);
});

test('the inbox lists completed deliveries from their manifests, with the receipt details', async () => {
  const digest = (n: number) => String(n).repeat(64);
  const prefix = 'test/dlt-viaggi/';
  const receipt = Buffer.from('<ns3:NotificaScarto xmlns:ns3="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/messaggi/v1.0"><IdentificativoSdI>11</IdentificativoSdI><NomeFile>IT18689351007_abcde.xml</NomeFile><ListaErrori><Errore><Codice>00403</Codice></Errore></ListaErrori></ns3:NotificaScarto>');
  const objects: Record<string, Buffer> = {
    [`${prefix}TrasmissioneFatture/NotificaScarto/${digest(1)}/manifest.json`]: Buffer.from(JSON.stringify({ service: 'TrasmissioneFatture', operation: 'NotificaScarto', identificativoSdI: '11', attachments: [{ role: 'file', name: 'IT18689351007_abcde_NS_001.xml', sha256: 'c'.repeat(64) }] })),
    [`${prefix}TrasmissioneFatture/NotificaScarto/${digest(1)}/attachments/file-${'c'.repeat(64)}.bin`]: receipt,
    [`${prefix}RicezioneFatture/RiceviFatture/${digest(2)}/manifest.json`]: Buffer.from(JSON.stringify({ service: 'RicezioneFatture', operation: 'RiceviFatture', identificativoSdI: '12', attachments: [{ role: 'file', name: 'IT18689351007_fghij.xml', sha256: 'd'.repeat(64) }, { role: 'metadata', name: 'IT18689351007_fghij_MT_001.xml', sha256: 'e'.repeat(64) }] })),
    [`${prefix}TrasmissioneFatture/RicevutaConsegna/${digest(3)}/raw/${'f'.repeat(64)}.bin`]: Buffer.from('partial'),
    [`${prefix}diagnostics/storage.json`]: Buffer.from('{}'),
  };
  const times: Record<string, string> = { [digest(1)]: '2026-12-07T10:00:00.000Z', [digest(2)]: '2026-12-07T11:00:00.000Z' };
  const reader: S3Reader = {
    list: listed => Object.keys(objects).filter(key => key.startsWith(listed)).map(Key => ({ Key, LastModified: times[Key.split('/')[4]!] ?? '2026-12-07T09:00:00.000Z' })),
    get: key => objects[key] ?? assert.fail(`unexpected read ${key}`),
  };
  const { rows, incomplete } = await readInbox(reader, { prefix, details: true });
  // Receipt text never reaches the terminal as received unless it is a file name or a short code.
  objects[`${prefix}TrasmissioneFatture/NotificaScarto/${digest(1)}/attachments/file-${'c'.repeat(64)}.bin`] = Buffer.from(receipt.toString().replace('IT18689351007_abcde.xml', 'x\u009b2J').replace('00403', '\u009b31m'));
  const hostile = (await readInbox(reader, { prefix, details: true })).rows[1]!;
  assert.deepEqual([hostile.invoice, hostile.errors], ['(invalid name)', ['(invalid code)']]);
  objects[`${prefix}TrasmissioneFatture/NotificaScarto/${digest(1)}/attachments/file-${'c'.repeat(64)}.bin`] = receipt;
  assert.equal(incomplete, 1);
  assert.deepEqual(rows.map(row => [row.time, row.message, row.identificativoSdI, row.files.join('+'), row.invoice, row.errors?.join()]), [
    ['2026-12-07T11:00:00.000Z', 'Fattura ricevuta (WSR01)', '12', 'IT18689351007_fghij.xml+IT18689351007_fghij_MT_001.xml', undefined, undefined],
    ['2026-12-07T10:00:00.000Z', 'NS ricevuta di scarto (WST01)', '11', 'IT18689351007_abcde_NS_001.xml', 'IT18689351007_abcde.xml', '00403'],
  ]);
  assert.equal((await readInbox(reader, { prefix, since: '2026-12-07T10:30:00.000Z' })).rows.length, 1);
});
