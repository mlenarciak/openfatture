import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { prepareOpenings } from '../migration/prepare-openings.js';
import { inspectHandover } from '../migration/audit.js';
import { audit, handover, sourceId, type Handover } from '../migration/handover.js';

const now = new Date('2026-12-20T08:30:00Z');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
// From the synthetic srl-22.xml golden fixture.
const company = '20150261996';
const customer = '73635221994';
const third = createSyntheticIdentifiers(460).partitaIva();
type Aruba = Handover['aruba'][number];
type Metadata = Omit<Aruba, 'status' | 'outcome'>;
function sample(...entries: Array<Partial<Metadata>>): Handover {
  const rows: Metadata[] = entries.map((entry, i) => ({
    direction: 'outbound', supplier_vat: company, buyer_vat: customer, type: 'TD01', number: (i + 1) + '/01',
    date: '2026-12-01', sdi_id: String(100 + i), sha256: hash(String(i)), ...entry,
  }));
  return handover.parse({
    version: 1, company_vat: company, year: 2026, numbering: 'annual', complete: { register: true, aruba: true },
    register: rows.map((row, i) => ({
      ...row, source: { table: 'ledger', id: 'opaque' + i }, state: row.direction === 'outbound' ? 'issued' : 'recorded',
    })),
    aruba: rows.map(row => ({
      ...row, ...(row.direction === 'outbound' ? { status: 'Consegnata', outcome: 'RC' } : { status: 'received', outcome: 'received' }),
    })),
  });
}
function incoming(supplier = customer): Metadata {
  return {
    direction: 'inbound', supplier_vat: supplier, buyer_vat: company, type: 'TD01', number: 'INV-Z/26',
    date: '2026-12-01', sdi_id: '970', sha256: hash('received'),
  };
}
async function blocked(input: Handover, code: string) {
  const report = await audit(input, { now });
  assert.equal(report.status, 'blocked');
  assert.deepEqual(report.numbering_series, []);
  assert.ok(report.issues.some(issue => issue.code === code), JSON.stringify(report.issues));
}

test('reconciles by SdI id despite row order and keeps two independent, zero-prefixed registers', async () => {
  const input = sample({ number: '2/01', date: '2026-12-02' }, { number: '1/01', type: 'TD02', buyer_vat: null },
    { number: '1/06', type: 'TD04' }, incoming());
  input.aruba[1]!.status = 'Recapito impossibile';
  input.aruba[1]!.outcome = 'MC';
  input.register[2]!.source = { table: 'credits', id: input.register[0]!.source.id };
  assert.equal(sourceId(input.register[2]!.source), 'credits:opaque0');
  input.aruba.reverse();
  const report = await audit(input, { now });
  assert.equal(report.status, 'review');
  assert.equal(report.evidence, 'declared_hashes');
  assert.deepEqual(report.counts, { register: 4, aruba: 4, delivered: 2, received: 1, missed_delivery: 1, xml_verified: 0, blockers: 0 });
  assert.deepEqual(report.numbering_series, [
    { code: '01', year: 2026, next_invoice_number: 3, last_date: '2026-12-02', format: '{seq}/{code}' },
    { code: '06', year: 2026, next_invoice_number: 2, last_date: '2026-12-01', format: '{seq}/{code}' },
  ]);
  const json = JSON.stringify(report);
  for (const privateValue of [company, customer, 'opaque0', 'INV-Z/26', hash('received'), '970']) {
    assert.equal(json.includes(privateValue), false);
  }
});

test('same purchase number from different suppliers is valid, never changes a sales series', async () => {
  const input = sample(incoming(), { ...incoming(third), sha256: hash('other'), sdi_id: '971' });
  const result = await audit(input, { now });
  assert.equal(result.counts.received, 2);
  assert.equal(result.status, 'review');
  assert.deepEqual(result.numbering_series, []);
  await blocked(sample({}, { ...incoming(), buyer_vat: third }), 'wrong_company');
  await blocked(sample({ supplier_vat: third }), 'wrong_company');
  await blocked(sample({ buyer_vat: company }), 'wrong_company');
  input.aruba[0]!.supplier_vat = third;
  await blocked(input, 'document_mismatch');
});

test('an unfinished record, missing export, continuous counter or unaccounted attempt blocks all seeds', async () => {
  await blocked(sample(), 'empty_export');
  for (const side of ['register', 'aruba'] as const) {
    const input = sample({}, {});
    input.complete[side] = false;
    await blocked(input, 'incomplete_export');
    input.complete[side] = true;
    input[side].pop();
    await blocked(input, 'missing_' + side);
  }
  await blocked({ ...sample({}), numbering: 'continuous' }, 'continuous_numbering');
  for (const state of ['manual', 'draft', 'pending', 'rejected', 'recorded', 'unknown'] as const) {
    const input = sample({}, {});
    input.register[1]!.state = state;
    await blocked(input, 'register_not_final');
  }
  for (const field of ['sha256', 'sdi_id'] as const) await blocked(sample({}, { [field]: null }), 'missing_evidence');
});

test('a provider label alone is insufficient and a later successful upload cannot hide a prior refusal', async () => {
  for (const [status, outcome] of [
    ['Inviata', 'RC'], ['Presa in carico', 'unknown'], ['Scartata', 'NS'], ['Non consegnata', 'unknown'],
    ['Recapito impossibile', 'RC'], ['Errore elaborazione', 'unknown'], ['Consegnata', 'NS'], ['Consegnata', 'MC'],
    ['Accettata', 'RC'], ['Decorrenza termini', 'RC'], ['received', 'received'], ['unknown', 'unknown'],
  ] as const) {
    const input = sample({});
    Object.assign(input.aruba[0]!, { status, outcome });
    await blocked(input, 'unresolved_outcome');
  }
  const input = sample({});
  input.aruba.unshift({ ...input.aruba[0]!, status: 'Scartata', outcome: 'NS', sdi_id: '42' });
  await blocked(input, 'duplicate_number');
  await blocked(input, 'unresolved_outcome');
  assert.equal((await audit(input, { now })).counts.delivered, 0);
  const purchase = sample(incoming());
  purchase.aruba[0]!.outcome = 'RC';
  await blocked(purchase, 'unresolved_outcome');
});

test('reports every blocker in aggregate while bounding row details and holding unnumbered drafts', async () => {
  const rows = sample(...Array.from({ length: 135 }, () => ({})));
  rows.aruba.forEach(row => { row.status = 'Presa in carico'; row.outcome = 'unknown'; });
  const result = await audit(rows, { now });
  assert.equal(result.issues.length, 100);
  assert.equal(result.omitted_issues, 35);
  assert.deepEqual(result.by_reason, { unresolved_outcome: 135 });
  assert.deepEqual(result.numbering_series, []);
  const draft = sample({}, { number: null, sdi_id: null, sha256: null });
  draft.register[1]!.state = 'draft';
  draft.aruba.pop();
  await blocked(draft, 'register_not_final');
  await blocked(draft, 'missing_evidence');
});

test('detects conflicting evidence, duplicate source, duplicate file and duplicate SdI id on either side', async () => {
  for (const side of ['register', 'aruba'] as const) {
    const input = sample({}, {});
    const row = input[side][1]!;
    row.sdi_id = '112';
    await blocked(input, 'sdi_id_mismatch');
    row.sdi_id = '100';
    await blocked(input, 'duplicate_sdi_id');
    row.sdi_id = '101';
    row.sha256 = hash('changed');
    await blocked(input, 'hash_mismatch');
    row.sha256 = hash('0');
    await blocked(input, 'duplicate_xml');
    row.sha256 = hash('1');
    row.buyer_vat = third;
    await blocked(input, 'document_mismatch');
    row.number = '1/01';
    await blocked(input, 'duplicate_number');
  }
  const same = sample({}, {});
  same.register[1]!.source = same.register[0]!.source;
  await blocked(same, 'duplicate_source');
});

test('holds wrong years, regressions, gaps, ambiguous numbering and non-ordinary files', async () => {
  await blocked(sample({}, { date: '2027-01-01' }), 'wrong_year');
  await blocked(sample({ date: '2026-12-21' }), 'future_date');
  await blocked(sample({}, { date: '2026-11-01' }), 'date_regression');
  await blocked(sample({}, { number: '3/01' }), 'sequence_gap');
  await blocked(sample({ number: '2/01' }), 'sequence_gap');
  await blocked(sample({ number: '999999999/01' }), 'sequence_exhausted');
  for (const number of ['1/FV', '07/01', '1/2026', '01', '1/lower', '0/00', '1/-1', '1/ABC/1', '1/12345678901']) {
    await blocked(sample({ number }), 'unsupported_number');
  }
  for (const row of [{ format: 'FPA12' }, { type: 'TD18' }, { emitter: 'CC' }, { body_count: 2 },
    { container: 'p7m' }, { container: 'zip' }, { container: 'signed_xml' }] as const) await blocked(sample({}, row), 'unsupported_document');
});

test('Italy calendar boundary leaves a prior year as history and starts the next year independently', async () => {
  const before = new Date('2026-12-31T22:59:59Z');
  const after = new Date('2026-12-31T23:00:00Z');
  const old = sample({}, {});
  assert.equal((await audit(old, { now: before })).numbering_series[0]!.next_invoice_number, 3);
  const closed = await audit(old, { now: after });
  assert.equal(closed.status, 'history_only');
  assert.deepEqual(closed.numbering_series, []);
  const fresh = sample({ date: '2027-01-01', number: '1/0-X_1' });
  fresh.year = 2027;
  assert.equal((await audit(fresh, { now: after })).numbering_series[0]!.next_invoice_number, 2);
});

function local(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'handover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'private-manifest.json');
  function write(input: unknown) {
    writeFileSync(file, typeof input === 'string' ? input : JSON.stringify(input), { mode: 0o600 });
  }
  return { dir, file, write };
}

test('never discloses invalid fields, paths, private labels or malformed JSON and rejects overrides', async t => {
  const { dir, file, write } = local(t);
  const manifest = sample({});
  const raw = JSON.stringify(manifest);
  for (const input of [
    raw.replace('"issued"', '"pending","st\\u0061te":"issued"'), raw.replace('"annual"', '"continuous","numbering":"annual"'),
    { ...manifest, company_vat: '00000000000' }, { ...manifest, force: true }, { ...manifest, private_name: 'hidden' },
    { ...manifest, register: [{ ...manifest.register[0], source: { table: 'x', id: 'hidden:colon' } }] },
    { ...manifest, register: [{ ...manifest.register[0], source: { table: 'sales', id: 'a'.repeat(123) } }] },
    raw.replace('2026-12-01', '2026-02-29'), raw.replace(hash('0'), '../../hidden.xml'), 'not-json',
  ]) {
    write(input);
    const r = await inspectHandover([file], now);
    assert.equal(r.exit, 2);
    assert.doesNotMatch(JSON.stringify(r), /hidden|private|pending|00000000000/);
  }
  write(manifest);
  assert.equal((await inspectHandover([file, '--force'], now)).exit, 2);
  assert.equal((await inspectHandover([file, '--xml-dir', dir, '--force'], now)).exit, 2);
  assert.equal((await inspectHandover([file, '--xml-dir', file], now)).exit, 2);
  const link = join(dir, 'link');
  symlinkSync(file, link);
  for (const path of [dir, link, join(dir, 'absent')]) assert.equal((await inspectHandover([path], now)).exit, 2);
  const script = fileURLToPath(new URL('../migration/audit.ts', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', 'tsx', script, file, '--send'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, '');
  assert.equal(JSON.parse(result.stdout).error, 'invalid_arguments');
  assert.doesNotMatch(result.stdout, /private|--send/);
  write({ ...manifest, numbering: 'continuous' });
  assert.equal((await inspectHandover([file], now)).exit, 1);
});

const fixture = readFileSync(new URL('../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replace('<Numero>FV-12/2026</Numero>', '<Numero>1/01</Numero>');

test('the published example maps the exact synthetic file to its documented opening', async t => {
  const markdown = readFileSync(new URL('../../docs/srl-migration.md', import.meta.url), 'utf8');
  const blocks = Array.from(markdown.matchAll(/```json\n([\s\S]*?)\n```/g), match => JSON.parse(match[1]!));
  assert.equal(blocks.length, 2);
  const { dir, file, write } = local(t);
  write(blocks[0]);
  writeFileSync(join(dir, hash(fixture) + '.xml'), fixture);
  const result = await inspectHandover([file, '--xml-dir', dir], now);
  assert.equal(result.exit, 0);
  assert.ok('numbering_series' in result.report);
  assert.deepEqual(result.report.numbering_series, [blocks[1]]);
});

test('local XML mode compares untouched bytes to both digests, uses the XSD, and verifies document identity', async t => {
  const { file, write, dir } = local(t);
  const args = [file, '--xml-dir', dir];
  const xmlPath = join(dir, hash(fixture) + '.xml');
  write(sample({ sha256: hash(fixture) }));
  const inspect = async () => {
    const r = await inspectHandover(args, now);
    assert.ok('issues' in r.report);
    return r.report;
  };
  assert.equal((await inspect()).issues[0]?.code, 'missing_xml');
  writeFileSync(xmlPath, fixture + ' ');
  assert.equal((await inspect()).issues[0]?.code, 'wrong_xml_hash');
  writeFileSync(xmlPath, fixture);
  const result = await inspect();
  assert.equal(result.status, 'review');
  assert.equal(result.evidence, 'local_xml');
  assert.equal(result.counts.xml_verified, 1);
  assert.equal(result.numbering_series[0]?.code, '01');
  // The very same archived file reconciles for the buyer as a purchase without opening a sales register.
  const purchase = sample({ sha256: hash(fixture), direction: 'inbound' });
  purchase.company_vat = customer;
  write(purchase);
  const inbound = await inspect();
  assert.equal(inbound.counts.received, 1);
  assert.deepEqual(inbound.numbering_series, []);
  for (const row of [{ type: 'TD02' }, { buyer_vat: third }, { number: '1/02' }, { date: '2026-11-30' }] as const) {
    write(sample({ ...row, sha256: hash(fixture) }));
    assert.equal((await inspect()).issues[0]?.code, 'xml_metadata_mismatch');
  }
  const body = fixture.match(/<FatturaElettronicaBody>[\s\S]*?<\/FatturaElettronicaBody>/)![0];
  for (const [bytes, reason] of [
    ['<!DOCTYPE x><x/>', 'invalid_xml'], ['<x>hidden</x>', 'invalid_xml'],
    [fixture.replace(body, body + body), 'unsupported_xml'],
    [fixture.replaceAll(company, third), 'xml_metadata_mismatch'],
    [fixture.replace('<Nazione>IT</Nazione>', '<Nazione>FR</Nazione>'), 'unsupported_xml'],
    [fixture.replace('<Divisa>EUR</Divisa>', '<Divisa>USD</Divisa>'), 'unsupported_xml'],
    [fixture.replace('</DatiGeneraliDocumento>', '<Causale>DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI</Causale></DatiGeneraliDocumento>'), 'unsupported_xml'],
    [fixture.replace('</FatturaElettronicaHeader>', '<SoggettoEmittente>CC</SoggettoEmittente></FatturaElettronicaHeader>'), 'unsupported_xml'],
  ] as const) {
    write(sample({ sha256: hash(bytes) }));
    writeFileSync(join(dir, hash(bytes) + '.xml'), bytes);
    const check = await inspect();
    assert.equal(check.issues[0]?.code, reason);
    assert.doesNotMatch(JSON.stringify(check), /hidden|DOCTYPE|Sandbox/);
    assert.deepEqual(check.numbering_series, []);
  }
});

test('a consumer invoice can omit the VAT number when the domestic XML has a valid private tax code', async t => {
  const { dir, file, write } = local(t);
  const consumer = createSyntheticIdentifiers(121).codiceFiscale();
  const personal = fixture.replace(/<IdFiscaleIVA>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>73635221994<\/IdCodice>\s*<\/IdFiscaleIVA>/,
    '<CodiceFiscale>' + consumer + '</CodiceFiscale>');
  for (const [xml, exit] of [[personal, 0], [personal.replace(consumer, '00000000000'), 1]] as const) {
    write(sample({ buyer_vat: null, sha256: hash(xml) }));
    writeFileSync(join(dir, hash(xml) + '.xml'), xml);
    const result = await inspectHandover([file, '--xml-dir', dir], now);
    assert.equal(result.exit, exit);
    assert.equal(JSON.stringify(result.report).includes(consumer), false);
  }
});

test('a symlink cannot stand in for archived XML', async t => {
  const { dir, file, write } = local(t);
  const bytes = join(dir, 'archived.xml');
  writeFileSync(bytes, fixture);
  symlinkSync(bytes, join(dir, hash(fixture) + '.xml'));
  write(sample({ sha256: hash(fixture) }));
  const check = await inspectHandover([file, '--xml-dir', dir], now);
  assert.equal(check.exit, 1);
  assert.ok('issues' in check.report);
  assert.equal(check.report.issues[0]?.code, 'missing_xml');
});

test('emits a private company and mode bound handover only from a complete local XML comparison', async t => {
  const { dir, file, write } = local(t);
  const target = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
  const args = [file, dir, target, 'test'];
  const manifest = sample({ sha256: hash(fixture) });
  write(manifest);
  assert.equal((await prepareOpenings(args, now)).exit, 1);
  writeFileSync(join(dir, hash(fixture) + '.xml'), fixture);
  const prepared = await prepareOpenings(args, now);
  assert.equal(prepared.exit, 0);
  assert.ok('report_sha256' in prepared.result);
  const report = prepared.result;
  assert.equal(report.livemode, false);
  assert.equal(report.numbering_series[0]?.next_invoice_number, 2);
  assert.equal(report.counts.xml_verified, 1);
  for (const hidden of [company, customer, 'opaque', dir, hash(fixture), 'supplier_vat', 'sdi_id', '<Numero>']) {
    assert.equal(JSON.stringify(report).includes(hidden), false);
  }
  assert.deepEqual(await prepareOpenings(args, now), prepared);
  const live = await prepareOpenings([file, dir, target, 'live'], now);
  assert.ok('report_sha256' in live.result);
  assert.notEqual(live.result.issuer_sha256, report.issuer_sha256);
  assert.notEqual(live.result.report_sha256, report.report_sha256);
  assert.equal((await prepareOpenings([...args, '--apply'], now)).exit, 2);
  assert.equal((await prepareOpenings(args, new Date('2026-12-31T23:00:00Z'))).exit, 1);
  write({ ...manifest, numbering: 'continuous' });
  assert.equal((await prepareOpenings(args, now)).exit, 1);
  write({ ...manifest, aruba: [] });
  assert.equal((await prepareOpenings(args, now)).exit, 1);
  writeFileSync(join(dir, hash(fixture) + '.xml'), fixture + ' ');
  write(manifest);
  assert.equal((await prepareOpenings(args, now)).exit, 1);
});

test('plain FV is an explicit choice, never inferred from suffixes or padded sequences', async t => {
  const { dir, file, write } = local(t);
  const args = [file, dir, 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF', 'test'];
  for (const number of ['01', '1/FV', '1/2026', '1']) {
    const xml = fixture.replace('<Numero>1/01</Numero>', '<Numero>' + number + '</Numero>');
    writeFileSync(join(dir, hash(xml) + '.xml'), xml);
    write(sample({ number, sha256: hash(xml) }));
    assert.equal((await prepareOpenings(args, now)).exit, 1);
    const prepared = await prepareOpenings([...args, '--plain-fv'], now);
    if (number !== '1') { assert.equal(prepared.exit, 1); continue; }
    assert.ok('numbering_series' in prepared.result);
    assert.deepEqual(prepared.result.numbering_series, [
      { code: 'FV', format: '{seq}', year: 2026, last_date: '2026-12-01', next_invoice_number: 2 },
    ]);
  }
});
