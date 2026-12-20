import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa';
import { buildReceipt } from '@openfatture/providers';
import { exerciseLegacyFixture, reviewLegacyOriginal, type LegacySnapshot } from '../migration/legacy-evidence.js';
import { digest, type Blocker, type LegacyApproval, type LegacyFiles } from '../migration/legacy-model.js';
import { golden, pin, sample } from './legacy-fixtures.js';

type Pair = { approval: LegacyApproval; files: LegacyFiles };
async function hold({ approval, files }: Pair, blocker: Blocker) {
  let leaked = false;
  const report = await exerciseLegacyFixture(approval, files, () => true, () => { leaked = true; });
  assert.equal(report.status, 'hold');
  assert.equal(report.blocker, blocker);
  assert.equal(report.can_issue, false);
  assert.equal(leaked, false);
}
async function inspect({ approval, files }: Pair) {
  const snapshots: LegacySnapshot[] = [];
  const report = await exerciseLegacyFixture(approval, files, (bytes, at) => {
    assert.equal(digest(bytes), digest(files.receipt));
    assert.equal(at, '2026-12-01T10:45:00.000Z');
    return true;
  }, value => { snapshots.push(value); });
  assert.equal(report.status, 'fixture_only', JSON.stringify(report));
  assert.equal(report.can_issue, false);
  assert.deepEqual(report.remaining_reviews, ['custody', 'prior_credit_history', 'correction_basis_and_timing']);
  assert.equal(snapshots.length, 1);
  const snapshot = snapshots[0]!;
  assert.ok(Object.isFrozen(snapshot.sale.vat_bands[0]));
  assert.equal(snapshot.signer, 'test_double');
  for (const secret of [approval.scope.account, approval.scope.company, approval.scope.issuer_vat,
    snapshot.sdi_id, snapshot.invoice.sha256, snapshot.scope.source_record, snapshot.sale.number, '73635221994']) {
    assert.equal(JSON.stringify(report).includes(secret), false);
  }
  return snapshot;
}

test('accepts structurally paired RC and MC only under the isolated test port and preserves the complete original', async () => {
  for (const type of ['RC', 'MC'] as const) {
    const source = sample(type);
    const snapshot = await inspect(source.seal());
    assert.deepEqual(snapshot.sale, source.register.sale);
    assert.deepEqual(snapshot.scope, source.register.scope);
    assert.deepEqual(snapshot.invoice, source.provider.invoice);
    assert.deepEqual(snapshot.receipt, source.provider.receipt);
    assert.deepEqual(snapshot.outcome, type === 'RC' ? { delivered_at: '2026-12-01T10:15:00.000Z' } : { available_on: '2026-12-01' });
    assert.equal(snapshot.observed_at, source.log.observed_at);
    assert.match(snapshot.approval_digest, /^[0-9a-f]{64}$/);
    const another = source.seal();
    another.approval.approval_id = 'review_2';
    const rechecked = await inspect(another);
    assert.equal(snapshot.delivery_key, rechecked.delivery_key);
    assert.notEqual(snapshot.approval_digest, rechecked.approval_digest);
  }
});

test('the real pinned Java handler rejects the untrusted test signature and returns no private snapshot', async () => {
  const { approval, files } = sample().seal();
  let called = false;
  const result = await reviewLegacyOriginal(approval, files, () => { called = true; });
  assert.equal(called, false);
  assert.equal(result.status, 'hold');
  assert.equal(result.blocker, 'receipt_signer');
  assert.equal(result.can_issue, false);
});

test('never substitutes an unavailable or negative signature decision and never emits raw callback errors', async () => {
  const { approval, files } = sample().seal();
  const unavailable = await exerciseLegacyFixture(approval, files, () => { throw new Error(approval.scope.company); });
  assert.equal(unavailable.blocker, 'verifier_unavailable');
  assert.equal(JSON.stringify(unavailable).includes(approval.scope.company), false);
  assert.equal((await exerciseLegacyFixture(approval, files, () => false)).blocker, 'receipt_signer');
  const failed = await exerciseLegacyFixture(approval, files, () => true, () => { throw new Error(approval.scope.account); });
  assert.equal(failed.blocker, 'snapshot_unavailable');
  assert.equal(JSON.stringify(failed).includes(approval.scope.account), false);
});

test('requires independently pinned manifests, exact file bytes, actor separation and a single canonical representation', async () => {
  const { approval, files } = sample().seal();
  await hold({ files, approval: { ...approval, reviewed_by: approval.prepared_by } }, 'invalid_approval');
  await hold({ files, approval: { ...approval, expires_at: approval.approved_at } }, 'approval_expired');
  for (const field of ['register', 'provider', 'receipt_log', 'invoice', 'receipt'] as const) {
    const changed = Buffer.from(files[field]);
    changed[0] ^= 0x01;
    await hold({ approval, files: { ...files, [field]: changed } }, 'digest_mismatch');
    await hold({ approval, files: { ...files, [field]: changed.subarray(1) } }, 'length_mismatch');
    await hold({ approval, files: { ...files, [field]: new Uint8Array() } }, 'missing_evidence');
  }
  const register = Buffer.from('{"object":"hidden",' + Buffer.from(files.register).toString('utf8').slice(1));
  await hold({ files: { ...files, register }, approval: { ...approval, register: pin(register) } }, 'invalid_manifest');
  const foreign = sample();
  foreign.provider.scope.company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  await hold(foreign.seal(), 'scope_mismatch');
  const mismatched = sample();
  mismatched.log.receipt.sha256 = 'f'.repeat(64);
  await hold(mismatched.seal(), 'delivery_mismatch');
});

test('holds missing, changed or non-B2B receipt proofs even when signed verification would be stubbed positive', async () => {
  for (const [change, blocker] of [
    [(s: string) => s.replace(/<Hash>.*?<\/Hash>/, ''), 'receipt_hash'],
    [(s: string) => s.replace(/<Hash>.*?<\/Hash>/, '<Hash>' + '0'.repeat(64) + '</Hash>'), 'receipt_hash'],
    [(s: string) => s.replace('421010101012', '421010101013'), 'delivery_mismatch'],
    [(s: string) => s.replace('Z0001.xml', 'Z0002.xml'), 'delivery_mismatch'],
    [(s: string) => s.replaceAll('RicevutaConsegna', 'RicevutaScarto'), 'unsupported_receipt'],
    [(s: string) => s.replace('fattura/messaggi/v1.0', 'fattura/messaggi/v1.1'), 'invalid_receipt'],
    [(s: string) => s.replace(/<ds:Signature>[\s\S]*?<\/ds:Signature>/, ''), 'invalid_receipt'],
    [(s: string) => s.replace('<ds:SignatureValue>VEVTVA==', '<ds:SignatureValue>'), 'receipt_signer'],
    [(s: string) => s.replace('11:00:00+01:00', '11:01:00+01:00'), 'receipt_time'],
    [(s: string) => s.replace('11:15:00+01:00', '11:15:00'), 'receipt_time'],
    [(s: string) => s.replace('11:15:00+01:00', '10:59:00+01:00'), 'receipt_time'],
    [(s: string) => s.replace('11:15:00+01:00', '12:00:00+01:00'), 'receipt_time'],
  ] as const) await hold(sample('RC', golden(), change).seal(), blocker);
  await hold(sample('MC', golden(), s => s.replace('2026-12-01</DataMessa', '2026-12-03</DataMessa')).seal(), 'receipt_time');
  const tooLate = sample();
  tooLate.log.observed_at = '2026-12-03T00:00:00.000Z';
  await hold(tooLate.seal(), 'receipt_time');
  const demo = sample('RC', golden(), () => buildReceipt({
    type: 'RC', invoice_file_name: 'IT01234567897_Z0001.xml', sdi_id: '421010101012', hash: digest(golden()),
    received_at: new Date('2026-12-01T10:00:00Z'), outcome_at: new Date('2026-12-01T10:15:00Z'),
  }).xml);
  await hold(demo.seal(), 'invalid_receipt');
});

test('uses the supplier identity rather than the transmitter, and separately checks business, entity and individual buyers', async () => {
  const xml = golden().replace('20150261996', '01234567897');
  await inspect(sample('RC', xml).seal());
  const ids = createSyntheticIdentifiers(787);
  const replacement = (tax: string, personal = false) => xml
    .replace(/<IdFiscaleIVA>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>73635221994<\/IdCodice>\s*<\/IdFiscaleIVA>/,
      '<CodiceFiscale>' + tax + '</CodiceFiscale>')
    .replace('<Denominazione>Cliente Sandbox SRL</Denominazione>', personal ? '<Nome>Cliente</Nome><Cognome>Sandbox</Cognome>' : '<Denominazione>Ente Sandbox</Denominazione>')
    .replace('SBX0000', '0000000');
  for (const buyer of [
    { type: 'it_entity' as const, tax_code: ids.entityCodiceFiscale() },
    { type: 'it_individual' as const, tax_code: ids.codiceFiscale({ sex: 'F', birth_date: '1989-12-31' }) },
  ]) {
    const creditable = sample('RC', replacement(buyer.tax_code, buyer.type === 'it_individual'));
    creditable.register.sale.buyer = buyer;
    assert.deepEqual((await inspect(creditable.seal())).sale.buyer, buyer);
  }
  await hold(sample('RC', xml.replace('73635221994', ids.partitaIva())).seal(), 'buyer_mismatch');
  await hold(sample('RC', xml.replace('20150261996', ids.partitaIva())).seal(), 'issuer_mismatch');
  const otherNumber = sample();
  otherNumber.register.sale.number = '12';
  await hold(otherNumber.seal(), 'register_mismatch');
});

test('preserves travel and exempt VAT bands and guards negative adjustments to the cent', async () => {
  const margin = sample('RC', golden('srl-travel-margin'));
  const exempt = sample('MC', golden('srl-other-exempt'));
  Object.assign(margin.register.sale, {
    tax_regime: 'RF11', document_total: '1247.47', number: 'VI-1/2026',
    vat_bands: [
      { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter DPR 633/1972', taxable_amount: '1265.92', vat_amount: '0.00' },
      { rate: '0.00', nature: 'N2.2', legal_reference: 'Norma di prova N2.2', taxable_amount: '-18.45', vat_amount: '0.00' },
    ],
  });
  assert.deepEqual((await inspect(margin.seal())).sale, margin.register.sale);
  margin.register.sale.vat_bands[1]!.taxable_amount = '-18.44';
  await hold(margin.seal(), 'register_mismatch');
  Object.assign(exempt.register.sale, {
    tax_regime: 'RF18', document_total: '122.45', number: 'AS-1/2026', insurance_marker: 'NB1',
    vat_bands: [{ rate: '0.00', nature: 'N4', legal_reference: 'Art. 10 c. 1 n. 2 DPR 633/1972', taxable_amount: '122.45', vat_amount: '0.00' }],
  });
  assert.equal((await inspect(exempt.seal())).sale.insurance_marker, 'NB1');
  delete exempt.register.sale.insurance_marker;
  await hold(exempt.seal(), 'register_mismatch');
  await hold(sample('RC', golden().replace('1878.80', '1878.79')).seal(), 'amount_mismatch');
});

test('requires every VAT band on an advance and keeps a separate travel stamp amount', async () => {
  const advance = sample('RC', golden('srl-advance'));
  Object.assign(advance.register.sale, {
    document_type: 'TD02', number: 'AC-1/2026', document_total: '129.74',
    vat_bands: [
      { rate: '10.00', esigibilita: 'I', taxable_amount: '101.07', vat_amount: '10.11' },
      { rate: '22.00', esigibilita: 'I', taxable_amount: '15.21', vat_amount: '3.35' },
    ],
  });
  assert.equal((await inspect(advance.seal())).sale.vat_bands.length, 2);
  advance.register.sale.vat_bands.pop();
  await hold(advance.seal(), 'register_mismatch');
  const travel = sample('MC', golden('srl-travel-non-taxable'));
  Object.assign(travel.register.sale, {
    tax_regime: 'RF11', document_total: '922.85', number: 'VI-2/2026', stamp_amount: '2.00',
    vat_bands: [
      { rate: '0.00', nature: 'N3.6', legal_reference: 'Art. 74-ter c. 6 DPR 633/1972', taxable_amount: '920.85', vat_amount: '0.00' },
      { rate: '0.00', nature: 'N1', legal_reference: 'Esclusa art. 15 DPR 633/1972', taxable_amount: '2.00', vat_amount: '0.00' },
    ],
  });
  assert.equal((await inspect(travel.seal())).sale.stamp_amount, '2.00');
  travel.register.sale.stamp_amount = null;
  await hold(travel.seal(), 'register_mismatch');
});

test('rejects unsupported containers, intermediary roles, self-billing, PP, ambiguous bodies, signed invoices and test documents', async () => {
  for (const ext of ['xml.p7m', 'zip']) {
    const wrapped = sample();
    wrapped.register.invoice.file_name = wrapped.provider.invoice.file_name = 'IT01234567897_Z0001.' + ext;
    await hold(wrapped.seal(), 'unsupported_container');
  }
  const xml = golden();
  const body = xml.match(/<FatturaElettronicaBody>[\s\S]*?<\/FatturaElettronicaBody>/)![0];
  for (const [changed, blocker] of [
    [xml.replace(body, body + body), 'unsupported_invoice'],
    [xml.replace('FV-12/2026', '123/PP'), 'unsupported_role'],
    [xml.replace('TD01', 'TD04'), 'unsupported_invoice'],
    [xml.replace('</FatturaElettronicaHeader>', '<SoggettoEmittente>CC</SoggettoEmittente></FatturaElettronicaHeader>'), 'unsupported_role'],
    [xml.replace('</FatturaElettronicaHeader>', '<SoggettoEmittente>TZ</SoggettoEmittente></FatturaElettronicaHeader>'), 'unsupported_role'],
    [xml.replace('</p:FatturaElettronica>', '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/></p:FatturaElettronica>'), 'unsupported_invoice'],
    [xml.replace('</DatiGeneraliDocumento>', '<Causale>' + TEST_MODE_CAUSALE + '</Causale></DatiGeneraliDocumento>'), 'unsupported_invoice'],
  ] as const) await hold(sample('RC', changed).seal(), blocker);
});
