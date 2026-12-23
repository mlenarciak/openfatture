import { expect } from 'vitest';
import { canonical } from '../../src/v1/canonical.js';
import { sha256 } from '../../src/v1/invoice-files.js';
import { download as periodFile } from '../../src/v1/period-schema.js';
import { download, type StatementInput } from '../../src/v1/statement-export-schema.js';
import type { reconciliation } from './statements.js';

export const path = '/v1/statement_exports';
export const periods = '/v1/period_exports';
export type Books = Awaited<ReturnType<typeof reconciliation>>;

export async function monthly(t: Books, period = '2026-12') {
  const response = await t.post(periods, { period });
  expect([200, 201], response.body).toContain(response.statusCode);
  const closed = periodFile.parse((await t.get(periods + '/' + response.json().id)).json());
  return { closed, proof: { period_export: closed.id, period_sha256: closed.sha256 } };
}

export async function freeze(t: Books, proof: StatementInput, auth = t.as()) {
  const response = await t.post(path, proof, auth);
  expect(response.statusCode, response.body).toBe(201);
  expect(response.headers['cache-control']).toContain('no-store');
  const next = await t.get(path + '/' + response.json().id, auth);
  expect(next.statusCode, next.statusCode === 200 ? '' : next.body).toBe(200);
  expect(next.headers['cache-control']).toContain('no-store');
  const file = download.parse(next.json());
  const { report, ...item } = file;
  expect(item).toEqual(response.json());
  expect(item).toMatchObject(proof);
  expect(item.sha256).toBe(sha256(canonical(report)));
  expect(item.bytes).toBe(Buffer.byteLength(canonical(report)));
  expect(report.totals).toEqual(item.totals);
  return file;
}
