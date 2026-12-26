import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  maxStatementBytes, maxStatementRows, prepareStatement, statementHeader, verifyImport,
} from '../src/statement-file.js';

const target = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', account: 'main', livemode: false };
const encode = (text: string) => new TextEncoder().encode(text);
const sha = (source: string) => createHash('sha256').update(source).digest('hex');
const now = new Date('2026-12-01T23:15:00Z');
const raw = '0001,2026-12-02,credit,0.01,EUR';
const file = statementHeader + '\n' + raw + '\n';
const prepare = (text: string, data = target) => prepareStatement(encode(text), data, now);
it('accepts UTF-8 BOM, semicolons and Italian decimals while preserving the original bytes and exact entry identifiers', async () => {
  const source = '\ufeffreference;date;direction;amount;currency\r\nPrivateA;2026-12-02;credit;100,09;EUR\r\n' +
    'privatea;2026-12-01;credit;0.01;EUR\r\n0001;2026-11-30;debit;100,10;EUR\r\n';
  const result = await prepare(source);
  expect(result.summary).toEqual({ ...target, evidence_sha256: sha(source), rows: 3, credit: '100.10', debit: '100.10' });
  expect(result.entries.map(x => x.reference_sha256)).toEqual(['PrivateA', 'privatea', '0001'].map(sha));
  expect(result.entries.map(x => x.amount)).toEqual(['100.09', '0.01', '100.10']);
  expect(JSON.stringify(result)).not.toContain('PrivateA');
  expect((await prepare(file)).entries[0]!.reference_sha256).toBe(result.entries[2]!.reference_sha256);
});
it('pins exact bytes and target, independently of the caller buffer and later date', async () => {
  const data = Buffer.from(file);
  const pending = prepareStatement(data, target, now);
  data.fill(0);
  const original = await pending;
  expect(original).toEqual(await prepare(file));
  expect(original).toEqual(await prepareStatement(encode(file), target, new Date('2026-12-02T10:00:00Z')));
  for (const candidate of [await prepare(file.trim()), await prepare(file, { ...target, livemode: true }),
    await prepare(file, { ...target, company: target.company.slice(0, -1) + 'F' }), await prepare(file, { ...target, account: 'backup' })]) {
    expect(candidate.confirmation).not.toBe(original.confirmation);
  }
  await expect(prepareStatement(encode(file), target, new Date('2026-12-01T22:59:59Z'))).rejects.toMatchObject({ code: 'date', line: 2 });
});
it('validates every line before returning any entry, with a precise line and no private text in failures', async () => {
  for (const [bad, code] of [[raw, 'duplicate'], [raw + ',surprise', 'format'], [raw.replace('0001', ' example'), 'reference'],
    [raw.replace('0001', '=Private'), 'reference'], [raw.replace('0001', 'of_live_1234'), 'reference'],
    [raw.replace('0.01', '-0.01'), 'amount'], [raw.replace('0.01', '0.00'), 'amount'], [raw.replace('0.01', '1e10'), 'amount'],
    [raw.replace('2026-12-02', '2026-02-29'), 'date'], [raw.replace('EUR', 'GBP'), 'currency'],
    [raw.replace('credit', 'unknown'), 'direction']] as const) {
    const candidate = code === 'duplicate' ? bad : bad.replace(/^0001,/, 'second,');
    await expect(prepare(file + candidate)).rejects.toMatchObject({ code, message: code, line: 3 });
  }
  await expect(prepare(file.replace('amount', 'name'))).rejects.toMatchObject({ code: 'header' });
  await expect(prepare(file, { ...target, account: '0-main' })).rejects.toMatchObject({ code: 'account' });
  await expect(prepare(file, { ...target, company: 'unknown' })).rejects.toMatchObject({ code: 'company' });
  await expect(prepareStatement(new Uint8Array([0xff]), target, now)).rejects.toMatchObject({ code: 'format' });
  await expect(prepareStatement(new Uint8Array(maxStatementBytes + 1), target, now)).rejects.toMatchObject({ code: 'size' });
});
it('limits batches and sums more than the maximum individual amount in exact cents', async () => {
  const batch = statementHeader + '\n' + Array.from({ length: maxStatementRows }, (_, i) =>
    'R-' + i + ',2026-12-01,debit,99999999999.99,EUR').join('\n');
  expect((await prepare(batch)).summary.debit).toBe('49999999999995.00');
  await expect(prepare(batch + '\n' + raw)).rejects.toMatchObject({ code: 'limit' });
  await expect(prepare(statementHeader)).rejects.toMatchObject({ code: 'limit' });
});
it('checks the returned movement, allowing earlier evidence only when the entry already existed', async () => {
  const input = (await prepare(file)).entries[0]!;
  const row = { ...input, ...target, version: 0, previous_sha256: null, matched: '0.00', remaining: input.amount, state: 'unmatched',
    object: 'statement_movement', id: 'stm_01JF9B6Z3V8Q4W2N7R5T0YXKCB', evidence_sha256: sha('original') };
  const signed = { ...row, review_sha256: sha(JSON.stringify(row, Object.keys(row).sort())) };
  expect(await verifyImport(signed, input, target, false)).toEqual({ id: row.id, sameEvidence: false });
  await expect(verifyImport(signed, input, target, true)).rejects.toThrow();
  for (const invalid of [{ matched: '0.01' }, { state: 'matched' }, { remaining: '0.00' }, { version: 1 }, { remaining: '0.0' }]) {
    const changed = { ...row, ...invalid };
    const envelope = { ...changed, review_sha256: sha(JSON.stringify(changed, Object.keys(changed).sort())) };
    await expect(verifyImport(envelope, input, target, false)).rejects.toThrow();
  }
  for (const change of [{ amount: '0.02' }, { company: 'else' }, { livemode: true }, { review_sha256: sha('tamper') }]) {
    await expect(verifyImport({ ...signed, ...change }, input, target, false)).rejects.toThrow();
  }
});
