import { beforeAll, expect, it } from 'vitest';
import { byteDigest } from '../src/lib/checksum';
import { chronology, nextSteps, validate, verifiedDraft, type Message, type Draft } from '../src/features/invoices/activity-model';
import type { Payment } from '../src/features/invoices/payment-form';
import type { Transmission } from '../src/features/invoices/model';
import { useItalian } from './italian';

beforeAll(useItalian);
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const invoice = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const id = 'msg_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const scope = { company, live: true, invoice };
const actor = { type: 'user' as const, id: 'alice' };
const row: Message = {
  object: 'communication', company, invoice, livemode: true, id, day: '2026-12-07', number: '1', kind: 'courtesy', language: 'it',
  content: { recipient: 'buyer@example.invalid', subject: 'Copia', body: 'Test', attach_pdf: true, remaining: null, due_date: null },
  created: '2026-12-07T10:00:00Z', actor, version: 1, observations: [], status: 'prepared', automatic_delivery: false, delivery_verified: false,
};
it('fails closed on scope, mode, forged recipient or observation state and blocks another send after delivery', () => {
  validate(row, scope, 'courtesy');
  for (const patch of [{ company: 'another' }, { invoice: 'another' }, { kind: 'reminder' }, { livemode: false },
    { version: 2 }, { status: 'sent' }, { content: { ...row.content, recipient: 'alice\r\nBcc: other@example.invalid' } }]) {
    expect(() => validate({ ...row, ...patch } as Message, scope, 'courtesy')).toThrow();
  }
  expect(() => validate({ ...row, livemode: false, status: 'captured' }, { ...scope, live: false }, 'courtesy')).toThrow();
  expect(nextSteps('captured')).not.toContain('delivered');
  expect(nextSteps('delivered')).toEqual(['complaint']);
  expect(nextSteps('complaint')).toEqual([]);
});

it('matches a private email file to this author’s invoice, checks bytes and rejects additional recipients even with a matching digest', async () => {
  const draft = async (value: string): Promise<Draft> => ({
    object: 'communication_draft', company, invoice, id, livemode: true, file_name: id + '.eml',
    sha256: await byteDigest(new TextEncoder().encode(value)), bytes: value.length, eml: value, attachment_sha256: 'a'.repeat(64),
  });
  const value = 'X-Unsent: 1\r\nTo: buyer@example.invalid\r\nSubject: Copy\r\nMIME-Version: 1.0\r\n\r\nExample\r\n';
  const file = await draft(value);
  expect(await (await verifiedDraft(file, row)).text()).toBe(value);
  for (const change of [{ id: 'other' }, { company: 'other' }, { bytes: 42 }, { sha256: '0'.repeat(64) }, { attachment_sha256: null },
    { file_name: 'other.eml' }, { invoice: 'other' }]) await expect(verifiedDraft({ ...file, ...change }, row)).rejects.toThrow();
  for (const data of [value.replace('buyer', 'other'), value.replace('MIME', 'Cc: other@example.invalid\r\nMIME'), value.replaceAll('\r', '')]) {
    await expect(verifiedDraft(await draft(data), row)).rejects.toThrow();
  }
  await expect(verifiedDraft(file, { ...row, status: 'cancelled' })).rejects.toThrow();
});

it('sorts by recorded time while keeping civil dates and an unobserved acceptance out of the timeline', () => {
  const attempt = { number: 1, created: '2026-12-05T11:00:00Z', evidence: { outcome_observed_at: '2026-12-05T12:00:00Z' } } as Transmission;
  const observed: Message = { ...row, status: 'sent', version: 2, observations: [{
    created: '2026-12-08T10:00:00Z', actor, version: 2, observed_on: '2026-12-07', status: 'sent', evidence_sha256: 'b'.repeat(64),
  }] };
  const payment = { created: '2026-12-07T12:00:00Z', date: '2026-12-05', id: 'receipt' } as Payment;
  const result = chronology({ finalized_at: '2026-12-05T11:00:00Z' }, [attempt], [observed], [payment]);
  expect(result.map(item => item.step)).toEqual(['observed', 'payment', 'message', 'outcome', 'queued', 'finalized']);
});
