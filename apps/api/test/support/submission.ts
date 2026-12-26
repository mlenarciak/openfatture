import { readFileSync } from 'node:fs';
import { expect, onTestFinished, vi } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { KeyValueStore } from '@openfatture/storage';
import { MemoryArtifacts } from '../../src/artifacts.js';
import { tenantScope } from '../../src/repo/index.js';
import { sha256 } from '../../src/v1/invoice-files.js';
import type { Command } from '../../src/v1/submission-schemas.js';
import { harness, NOW } from './companies.js';

export const root = '/v1/test_helpers/invoice_submissions';
export const preview = '/v1/invoice_submissions/preview';
export const registers = '/v1/numbering_series';
export const profile = createPresetProfile('srl');
const template = readFileSync(new URL('../../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8');
export function xml(n = 7, note = 'A', date = '2026-12-01', code = 'ERP') {
  return template.replaceAll('20150261996', profile.identity.vat_number)
    .replace('<Data>2026-12-01</Data>', `<Data>${date}</Data>`)
    .replace('<Numero>FV-12/2026</Numero>', `<Numero>${n}/${code}</Numero>`)
    .replace('</DatiGeneraliDocumento>', `<Causale>${TEST_MODE_CAUSALE}</Causale><Causale>${note}</Causale></DatiGeneraliDocumento>`);
}

export async function setup(kv?: KeyValueStore) {
  let now = NOW;
  const artifacts = new MemoryArtifacts();
  const jobs = vi.fn();
  const h = harness(kv, { now: () => now, artifacts, worker: handle, dispatchJob: jobs });
  onTestFinished(async () => { await h.app.close(); });
  const company = await h.create('owner', { profile });
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const actor = (who = 'owner', mode = 'test', id = company.id) => h.as(who, { 'openfatture-company': id, 'openfatture-mode': mode });
  const get = (url: string, headers = actor()) => h.call({ url, headers });
  const post = (url: string, payload: object, headers = actor()) => h.call({ method: 'POST', url, headers, payload });
  const register = (code: string, year = 2026) => post(registers, {
    code, year, next_invoice_number: 7, numbering_authority: 'erp', confirm_external_writer: true,
  });
  const created = await register('ERP');
  expect(created.statusCode, created.body).toBe(201);
  const next = async (year = 2026) => (await get(registers + '?year=' + year)).json().data
    .find((item: { code: string }) => item.code === 'ERP').next_number as string;
  async function prepare(file = xml(), corrects?: string, outcome: Command['outcome'] = 'RC', reference = 'erp-7', series = 'ERP'): Promise<Command> {
    const source = { xml: file, series, filing_status: 'not_submitted' as const, ...(corrects ? { corrects } : {}) };
    const response = await post(preview, source);
    expect(response.statusCode, response.body).toBe(200);
    const review = response.json();
    expect(review.matches, JSON.stringify(review.findings)).toBe(true);
    const { number, date, document_total } = review.documents[0]!;
    return { ...source, client_reference_id: reference, outcome, expected: {
      number, date, document_total, buyer_vat_number: review.buyer.vat_number, source_sha256: sha256(file), review_sha256: review.review_sha256,
    } };
  }
  return { ...h, jobs, artifacts, company, actor, scope, get, post, register, next, prepare, tick: (date: Date) => { now = date; } };
}
