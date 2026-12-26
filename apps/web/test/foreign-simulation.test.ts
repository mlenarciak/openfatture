import { expect, it } from 'vitest';
import { unnumberExample } from '@openfatture/domain/self-invoice-example';
import { byteDigest, checksum } from '../src/lib/checksum';
import type { Draft } from '../src/features/invoices/foreign-model';
import { inspectHistory, verifyFile, type History, type Trial } from '../src/features/invoices/foreign-simulation';

const digest = (xml: string) => byteDigest(new TextEncoder().encode(xml));
const content = (sequence: string) => '<ProgressivoInvio>' + ('TESTAF' + sequence).slice(-10) + '</ProgressivoInvio>' +
  '<Numero>TEST-AF/' + sequence + '</Numero><Denominazione>Fornitore</Denominazione>';
const blob = (xml: string, type = 'application/xml') => new Blob([xml], { type });
async function fixture(xml = content('1'), changes: object = {}) {
  const uid = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  const context = {
    company: 'cmp_' + uid, livemode: false, foreign_purchase: 'fpu_' + uid, self_invoice: 'sinv_' + uid,
    review_sha256: '1'.repeat(64),
  };
  const draft = { ...context, id: context.self_invoice, date: '2026-12-03', number: null, status: 'draft',
    example: { sha256: await digest(content('0')) } } as unknown as Draft;
  const fields = {
    ...context, object: 'self_invoice_simulation', simulated: true, actor: { type: 'user', id: 'alice' }, created: '2026-12-24T11:00:00Z',
    outcome: 'NS', attempt: 1, test_number: 'TEST-AF/1', test_year: 2026,
    xml: { bytes: new TextEncoder().encode(xml).length, sha256: await digest(xml), schemas: ['xsd'], test_marker: true }, ...changes,
  };
  const trial = { ...fields, simulation_sha256: await checksum(fields) } as Trial;
  const history: History = { ...context, livemode: false, object: 'self_invoice_simulations', next_attempt: 2, data: [trial] };
  return { history, trial, draft };
}

it('restores only the expected test number and its neutral progressive, including long counters', () => {
  for (const sequence of ['1', '123456789']) expect(unnumberExample(content(sequence), 'TEST-AF/' + sequence)).toBe(content('0'));
  expect(unnumberExample(content('1'), 'TEST-AF/2')).toBeUndefined();
  expect(unnumberExample(content('0'), 'TEST-AF/0')).toBeUndefined();
  expect(unnumberExample(content('1').replace('TESTAF1', 'TESTAF0'), 'TEST-AF/1')).toBeUndefined();
});

it('matches a complete history to one unnumbered draft and refuses edited or repeated attempts', async () => {
  const { draft, trial, history } = await fixture();
  await expect(inspectHistory(history, draft)).resolves.toEqual(history);
  await expect(inspectHistory(history, { ...draft, livemode: true })).rejects.toThrow();
  for (const entry of [
    { ...history, next_attempt: 1 }, { ...history, data: [{ ...trial, outcome: 'RC' as const }] },
    { ...history, data: [trial, trial], next_attempt: 3 }, { ...history, company: 'other' },
    (await fixture(undefined, { test_year: 2027 })).history, (await fixture(undefined, { self_invoice: 'sinv_OTHER' })).history,
  ]) await expect(inspectHistory(entry, draft)).rejects.toThrow();
});

it('checks the MIME type, digest, length and the original review before a local download', async () => {
  const { trial, draft } = await fixture();
  await expect(verifyFile(blob(content('1')), draft, trial)).resolves.toBeUndefined();
  await expect(verifyFile(blob(content('1'), 'text/html'), draft, trial)).rejects.toThrow();
  await expect(verifyFile(blob(content('1') + ' '), draft, trial)).rejects.toThrow();
  await expect(verifyFile(blob(content('2')), draft, trial)).rejects.toThrow();
  const changed = content('1').replace('Fornitore', 'Altro');
  const altered = await fixture(changed);
  await expect(verifyFile(blob(changed), draft, altered.trial)).rejects.toThrow();
});
