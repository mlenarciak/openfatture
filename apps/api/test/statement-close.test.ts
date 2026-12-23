import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { verifyStatementClose, type MatchingFile } from '@openfatture/domain/statement-close';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { freeze, monthly } from './support/statement-exports.js';
import { journal, reconciliation, review } from './support/statements.js';

async function reports() {
  const t = await reconciliation();
  const sale = await t.issue();
  const incoming = await t.incoming('2203');
  const customer = await t.posting(sale.id, 'first-private-ref', '41.20');
  const vendor = await t.posting(incoming.id, 'supplier-private-ref', '12.30');
  const adjusted = await t.posting(sale.id, 'cancel', '7.50');
  const omitted = await t.movement('personal', '50.00', 'debit');
  const receipt = await t.movement('rec', '55.00');
  const before = await t.movement('older', '12.05', 'credit', '2026-11-15');
  const supplier = await t.movement('out', '12.30', 'debit');
  expect((await t.post(journal(omitted.id), { ...review(omitted), action: 'exclude', reason: 'outside_books' })).statusCode).toBe(201);
  expect((await t.match(receipt.id, adjusted.id, '7.50')).statusCode).toBe(201);
  expect((await t.match(receipt.id, adjusted.id, 1)).statusCode).toBe(201);
  expect((await t.reverse(adjusted, 'wrong_document')).statusCode).toBe(201);
  expect((await t.match(receipt.id, customer.id, '10.05')).statusCode).toBe(201);
  expect((await t.match(before.id, customer.id, '3.10')).statusCode).toBe(201);
  expect((await t.match(supplier.id, vendor.id, '12.30')).statusCode).toBe(201);
  t.advance(30);
  const { closed, proof } = await monthly(t);
  const january = '2027-01-02';
  const after = await t.movement('later', '53.00', 'credit', january);
  const reversed = await t.reverse(customer, 'returned', january);
  const returned = await t.movement('returned', '41.20', 'debit', january);
  expect((await t.match(after.id, customer.id, '28.05')).statusCode).toBe(201);
  expect((await t.match(returned.id, reversed.json().id, '41.20')).statusCode).toBe(201);
  const statement = await freeze(t, proof);
  return { closed, statement, t, proof };
}

it('checks the close, both journals, prior unmatched cash, later returns and the exact payment set locally', async () => {
  const { closed, statement } = await reports();
  const checked = await verifyStatementClose(closed, closed.sha256, statement, statement.sha256);
  expect(checked).toEqual(statement.totals);
  expect(checked.credit).toMatchObject({
    within_month: '10.05', other_movements: '31.15', previous_movement_remaining: '8.95',
    movements: { amount: '55.00', remaining: '44.95' }, payments: { set_aside: '7.50', matched: '41.20' },
  });
  expect(checked.debit).toMatchObject({ within_month: '12.30', movements: { set_aside: '50.00' }, payments: { set_aside: '7.50' } });
  expect(checked.later_payments).toBe(1);
  expect(checked.later_movements).toBe(2);
  await expect(verifyStatementClose(closed, '0'.repeat(64), statement, statement.sha256)).rejects.toThrow();
  await expect(verifyStatementClose(closed, closed.sha256, statement, '1'.repeat(64))).rejects.toThrow();
  const pending = verifyStatementClose(closed, closed.sha256, statement, statement.sha256);
  statement.report.payments.length = 0;
  expect(await pending).toEqual(checked);
});

it('rejects altered links, scope, connected evidence and totals even after the outer report is reserialized', async () => {
  const { closed, statement, t, proof } = await reports();
  const corrupt = async (change: (file: typeof statement) => void) => {
    const file = structuredClone(statement);
    change(file);
    file.sha256 = sha256(canonical(file.report));
    file.bytes = Buffer.byteLength(canonical(file.report));
    await expect(verifyStatementClose(closed, closed.sha256, file, file.sha256)).rejects.toThrow();
  };
  await corrupt(file => { file.period_export = file.report.period_export = 'pex_01JF9B6Z3V8Q4W2N7R5T0YXKCB'; });
  await corrupt(file => { file.report.adjustments[0]!.actor.id = 'other'; });
  await corrupt(file => { file.report.movements[0]!.evidence_sha256 = '6'.repeat(64); });
  await corrupt(file => { file.report.payments[0]!.eligible = !file.report.payments[0]!.eligible; });
  await corrupt(file => { file.report.adjustments.pop(); });
  await corrupt(file => { file.report.payments.pop(); });
  await corrupt(file => { file.report.adjustments.push(file.report.adjustments[0]!); });
  await corrupt(file => { file.totals.credit.within_month = file.report.totals.credit.within_month = '0.00'; });
  await corrupt(file => { file.livemode = file.report.livemode = true; });
  const unrelated = await t.movement('unrelated', '10.00', 'credit', '2027-01-03');
  await corrupt(file => { file.report.movements.push(unrelated); file.report.totals.later_movements++; file.totals.later_movements++; });
  expect((await t.post('/v1/statement_exports', proof)).json().sha256).toBe(statement.sha256);
});

it('verifies a pair from disk with no credentials and reports no reference, actor or file data on failure', async () => {
  const { closed, statement } = await reports();
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-books-'));
  const save = (name: string, value: unknown) => writeFile(join(dir, name), JSON.stringify(value), { mode: 0o600 });
  const run = (period: string, digest: string) => promisify(execFile)(process.execPath, [
    '--no-warnings', '--experimental-strip-types', 'statement-close.mjs', 'monthly.json', period, 'bank.json', digest,
  ], { cwd: dir, env: {} });
  try {
    for (const asset of ['period-close.mjs', 'statement-close.mjs']) {
      await copyFile(fileURLToPath(new URL('../../docs/public/examples/' + asset, import.meta.url)), join(dir, asset));
    }
    await copyFile(fileURLToPath(new URL('../../../packages/domain/src/statement-close.ts', import.meta.url)), join(dir, 'statement-close.mts'));
    await save('monthly.json', closed);
    await save('bank.json', statement);
    const { stdout, stderr } = await run(closed.sha256, statement.sha256);
    expect(stderr).toBe('');
    expect(stdout).not.toMatch(/private-ref|owner|movements": \[|pay_|pur_|inv_|stm_/);
    expect(JSON.parse(stdout)).toMatchObject({ bank_coverage_verified: false, totals: statement.totals });
    await expect(run(closed.sha256, 'f'.repeat(64))).rejects.toMatchObject({ code: 1, stdout: '' });
    await expect(run(closed.sha256, 'not-a-digest')).rejects.toMatchObject({ code: 2, stdout: '' });
    const tampered: MatchingFile = structuredClone(statement);
    tampered.report.movements.length = 0;
    await save('bank.json', tampered);
    await expect(run(closed.sha256, statement.sha256)).rejects.toMatchObject({ code: 1, stdout: '' });
    await writeFile(join(dir, 'bank.json'), '{"private-ref": "sensitive"');
    await expect(run(closed.sha256, statement.sha256)).rejects.toMatchObject({
      code: 1, stdout: '', stderr: expect.not.stringMatching(/private-ref|sensitive|bank\.json/),
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
