import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEST_MODE_CAUSALE, validateXsd } from '@openfatture/fatturapa';
import { SANDBOX_SIGNATURE_METHOD } from '@openfatture/providers';
import { verifyArchivedReceipt } from '../migration/legacy-signature.js';
import { encodeCommissionDelivery, exerciseCommissionFixtures, reviewCommissions, type CommissionCase, type CommissionReport } from '../migration/commission.js';
import { type Blocker, type CommissionDelivery } from '../migration/commission-model.js';
import { customer, other, pin, sampleBatch, sampleCase, supplier } from './commission-fixtures.js';

function protectedReport(report: CommissionReport) {
  assert.ok(Object.isFrozen(report));
  assert.equal(report.can_send, false);
  assert.equal(report.can_issue, false);
  assert.equal(report.can_import, false);
  assert.ok(report.remaining_reviews.includes('counterparty_authority'));
  for (const token of [supplier, customer, 'Sandbox', 'SBX0011', 'case_1', '0001/04', 'acct_', 'cmp_', '4210101010', '122.00']) {
    assert.equal(JSON.stringify(report).includes(token), false);
  }
}

async function hold(row: CommissionCase, blocker: Blocker, batch = sampleBatch()) {
  let called = false;
  const report = await exerciseCommissionFixtures(batch, [row], () => { called = true; return true; });
  protectedReport(report);
  assert.equal(report.status, 'hold');
  assert.equal(report.blocker, blocker);
  assert.equal(called, false);
}

function changeProvider(row: CommissionCase, change: (delivery: CommissionDelivery) => void): CommissionCase {
  const data = JSON.parse(Buffer.from(row.provider).toString()) as CommissionDelivery;
  change(data);
  const provider = encodeCommissionDelivery(data);
  return { ...row, review: { ...row.review, provider: pin(provider) }, provider };
}

test('pairs taxable and zero-rate CC commissions, including an independently verified destination and MC', async () => {
  const rows = [sampleCase(), sampleCase({ seq: 2, stamp: 'absorbed', type: 'MC' }), sampleCase({ seq: 3, party: other, stamp: 'recharged' })];
  let verified = 0;
  const result = await exerciseCommissionFixtures(sampleBatch(rows.length), rows, (bytes, at) => {
    assert.deepEqual(bytes, rows[verified++]!.receipt);
    assert.equal(at, '2026-12-02T10:30:00.000Z');
    return true;
  });
  assert.equal(result.status, 'fixture_only', JSON.stringify(result));
  assert.equal(result.matched, 3);
  assert.equal(result.delivered, 2);
  assert.equal(result.unavailable, 1);
  assert.equal(verified, 3);
  protectedReport(result);
  for (const row of rows) {
    for (const schema of ['fatturapa-1.2.3', 'fatturapa-1.2.4'] as const) {
      assert.equal((await validateXsd(row.invoice, schema)).valid, true);
    }
    assert.equal((await validateXsd(row.receipt, 'receipts-b2b-1.0')).valid, true);
  }
});

test('the archive entry point refuses synthetic identities before invoking the pinned verifier', async () => {
  const report = await reviewCommissions(sampleBatch(), [sampleCase()]);
  assert.equal(report.status, 'hold');
  assert.equal(report.blocker, 'test_material');
  protectedReport(report);
});

test('the archive verifier rejects the synthetic signer even on an otherwise matching fixture', async () => {
  const report = await exerciseCommissionFixtures(sampleBatch(), [sampleCase()], verifyArchivedReceipt);
  assert.equal(report.status, 'hold');
  assert.equal(report.blocker, 'receipt_signer');
  protectedReport(report);
});

test('a missing verifier, an untrusted signature and a verifier failure are distinct holds', async () => {
  for (const [verifier, reason] of [
    [undefined, 'verifier_unavailable'], [() => false, 'receipt_signer'],
    [() => { throw new Error(supplier); }, 'verifier_unavailable'],
  ] as const) {
    const report = await exerciseCommissionFixtures(sampleBatch(), [sampleCase()], verifier);
    assert.equal(report.status, 'hold');
    assert.equal(report.blocker, reason);
    protectedReport(report);
  }
});

test('XSD-valid XML is insufficient when the wrong side issued, identities change, or the route differs', async () => {
  for (const [before, after, blocker] of [
    ['<SoggettoEmittente>CC</SoggettoEmittente>', '', 'roles'],
    ['<SoggettoEmittente>CC</SoggettoEmittente>', '<SoggettoEmittente>TZ</SoggettoEmittente>', 'roles'],
    ['<IdCodice>' + supplier, '<IdCodice>' + other, 'roles'],
    ['<CodiceFiscale>' + supplier, '<CodiceFiscale>' + other, 'roles'],
    ['<IdCodice>' + customer, '<IdCodice>' + other, 'roles'],
    ['<Nazione>IT', '<Nazione>DE', 'roles'],
    ['Agenzia Sandbox SRL', 'Impostore Sandbox SRL', 'roles'],
    ['<RegimeFiscale>RF18', '<RegimeFiscale>RF01', 'roles'],
    ['<CodiceDestinatario>SBX0011', '<CodiceDestinatario>SBX0013', 'channel'],
    ['<ProgressivoInvio>OLD1', '<ProgressivoInvio>OLD2', 'channel'],
    ['<Numero>0001/04', '<Numero>1/04', 'document'],
    ['<TipoDocumento>TD01', '<TipoDocumento>TD02', 'document'],
    ['</DatiGeneraliDocumento>', '<Causale>' + TEST_MODE_CAUSALE + '</Causale></DatiGeneraliDocumento>', 'test_material'],
  ] as const) {
    const row = sampleCase({ xml: original => original.replace(before, after) });
    assert.equal((await validateXsd(row.invoice, 'fatturapa-1.2.3')).valid, true, before);
    await hold(row, blocker);
  }
  await hold(sampleCase({ xml: text => text.replaceAll(supplier, 'SWAP').replaceAll(customer, supplier).replaceAll('SWAP', customer) }), 'roles');
});

test('rejects a second body, payment mismatches, malformed XML and unsupported containers', async () => {
  const doubled = sampleCase({ xml: text => text.replace(/<FatturaElettronicaBody>[\s\S]*<\/FatturaElettronicaBody>/, '$&$&') });
  assert.equal((await validateXsd(doubled.invoice, 'fatturapa-1.2.3')).valid, true);
  await hold(doubled, 'unsupported_xml');
  await hold(sampleCase({ xml: text => text.replace('<ImportoPagamento>122.00', '<ImportoPagamento>122.01') }), 'amount');
  await hold(sampleCase({ xml: text => text.replace('<DatiGenerali>', '<?invalid data?><DatiGenerali>') }), 'invalid_xml');
  await hold(sampleCase({ xml: () => '<!DOCTYPE xml><xml/>' }), 'invalid_xml');
  for (const extension of ['xml.p7m', 'zip']) {
    const row = sampleCase();
    row.review.invoice.file_name = row.review.invoice.file_name.replace(/xml$/, extension);
    await hold(changeProvider(row, provider => { provider.invoice = row.review.invoice; }), 'container');
  }
});

test('matches each VAT base, tax, reference and stamp decision without adding duty twice', async () => {
  const rate = sampleCase();
  rate.review.document.vat_bands[0]!.rate = '10.00';
  await hold(rate, 'vat');
  const recharge = sampleCase({ stamp: 'recharged' });
  recharge.review.document.stamp = 'absorbed';
  await hold(recharge, 'stamp');
  const reference = sampleCase({ stamp: 'absorbed' });
  reference.review.document.vat_bands[0]!.legal_reference = 'Diverso';
  await hold(reference, 'vat');
  await hold(sampleCase({ stamp: 'recharged', xml: text => text.replace('<ImportoBollo>2.00', '<ImportoBollo>4.00') }), 'stamp');
  await hold(sampleCase({ xml: text => text.replace('<ImportoTotaleDocumento>122.00', '<ImportoTotaleDocumento>122.01') }), 'amount');
  await hold(sampleCase({ xml: text => text.replace('<ImponibileImporto>100.00', '<ImponibileImporto>100.01') }), 'amount');
});

test('checks independent role evidence, period, scope and two reviewers', async () => {
  const role = sampleCase();
  role.review.role_evidence.supplier_vat = other;
  await hold(role, 'role_evidence');
  const expired = sampleCase();
  expired.review.role_evidence.valid_through = '2026-11-30';
  await hold(expired, 'role_evidence');
  const batch = sampleBatch();
  batch.scope.year = 2027;
  await hold(sampleCase(), 'scope', batch);
  await hold(sampleCase(), 'batch', { ...sampleBatch(), reviewed_by: 'Operator1' });
  await hold(sampleCase(), 'batch', sampleBatch(2));
  await hold(sampleCase(), 'batch', { ...sampleBatch(), reviewed_at: '2999-01-01T00:00:00Z' });
  const pp = sampleCase();
  pp.review.document.number = '0001/PP';
  pp.review.document.series = 'PP';
  await hold(pp, 'document');
  const mixed = sampleCase();
  mixed.review.scope.source = 'another_archive';
  await hold(mixed, 'scope');
  const sameRole = sampleBatch();
  sameRole.customer.vat = supplier;
  sameRole.scope.customer_vat = supplier;
  const wrong = sampleCase();
  wrong.review.scope.customer_vat = supplier;
  await hold(wrong, 'roles', sameRole);
});

test('uses the customer-owned number even across different suppliers, and detects duplicate files, IDs and source records', async () => {
  const row = sampleCase();
  await hold(row, 'occupied_number', { ...sampleBatch(), occupied_numbers: [row.review.document.number] });
  for (const key of ['number', 'sdi_id', 'source_record', 'filename', 'invoice_digest', 'receipt_digest'] as const) {
    const another = sampleCase({ seq: 2, party: other });
    if (key === 'number') another.review.document.number = row.review.document.number;
    else if (key === 'filename') another.review.invoice.file_name = row.review.invoice.file_name;
    else if (key === 'invoice_digest') another.review.invoice.sha256 = row.review.invoice.sha256;
    else if (key === 'receipt_digest') another.review.receipt.sha256 = row.review.receipt.sha256;
    else another.review[key] = row.review[key];
    const report = await exerciseCommissionFixtures(sampleBatch(2), [row, another], () => true);
    assert.equal(report.status, 'hold');
    assert.equal(report.case_index, 1);
    assert.equal(report.blocker, 'duplicate');
    assert.equal('matched' in report, false);
  }
});

test('requires exact reviewed bytes for every input and binds each provider record to the correct filing', async () => {
  for (const key of ['role_evidence', 'invoice', 'provider', 'receipt'] as const) {
    const row = sampleCase();
    await hold({ ...row, [key]: new Uint8Array() }, 'missing_evidence');
    await hold({ ...row, [key]: row[key].subarray(1) }, 'length');
    const changed = Buffer.from(row[key]);
    changed[0] ^= 1;
    await hold({ ...row, [key]: changed }, 'digest');
  }
  await hold(changeProvider(sampleCase(), provider => { provider.scope.company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCA'; }), 'delivery');
  await hold(changeProvider(sampleCase(), provider => { provider.sdi_id = '123'; }), 'delivery');
  const ambiguous = sampleCase();
  const provider = Buffer.from(Buffer.from(ambiguous.provider).toString().replace('{', '{"issued_by":"supplier",'));
  await hold({ ...ambiguous, provider, review: { ...ambiguous.review, provider: pin(provider) } }, 'delivery');
});

test('checks RC or MC against the exact original, destination and observation time', async () => {
  for (const [before, after, reason] of [
    ['<IdentificativoSdI>421010101001', '<IdentificativoSdI>421010101002', 'delivery'],
    ['Z0001.xml', 'Z0002.xml', 'delivery'],
    ['<Hash>', '<Hash>f', 'delivery'],
    ['<Codice>SBX0012', '<Codice>SBX0019', 'channel'],
    ['11:00:00+01:00', '11:01:00+01:00', 'receipt_time'],
    ['11:15:00+01:00', '11:55:00+01:00', 'receipt_time'],
    ['<ds:SignatureValue>VEVTVA==', '<ds:SignatureValue>', 'receipt_signer'],
    ['urn:fixture', SANDBOX_SIGNATURE_METHOD, 'test_material'],
  ] as const) {
    const row = sampleCase({ receipt: xml => xml.replace(before, after) });
    assert.equal((await validateXsd(row.receipt, 'receipts-b2b-1.0')).valid, true, before);
    await hold(row, reason);
  }
  await hold(sampleCase({ type: 'MC', receipt: xml => xml.replace('>2026-12-02</DataMessa', '>2026-12-03</DataMessa') }), 'receipt_time');
  await hold(sampleCase({ receipt: xml => xml.replace(/<Hash>.*?<\/Hash>/, '') }), 'receipt');
});
