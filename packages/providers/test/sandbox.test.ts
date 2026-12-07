import { validateXsd } from '@openfatture/fatturapa';
import { describe, expect, it } from 'vitest';
import {
  advanceSandboxClock, applyEvent, applySubmitOutcome, deriveTransmission, MAGIC_IDENTIFIERS, newAttempt, parseDuration, parseTestScenario, SANDBOX_CLOCK_START,
  sandboxMeaning, sandboxNow, sandboxProvider, sandboxSdiId, SandboxModeError, TestScenarioError, type ProviderEvent, type SubmitOutcome, type TestScenario, type TransmissionAttempt,
} from '../src/index.js';
import { business, context, prepared, privatePerson, RECEIVED, render } from './fixtures.js';

type Accepted = Extract<SubmitOutcome, { kind: 'accepted' }>;
const accepted = (outcome: SubmitOutcome): Accepted => {
  if (outcome.kind !== 'accepted') throw new Error(`expected accepted, got ${outcome.kind}`);
  return outcome;
};
const messageOf = (outcome: SubmitOutcome) => {
  const event = accepted(outcome).events!.find(entry => entry.type === 'outbound.message')!;
  if (event.type !== 'outbound.message') throw new Error('no message');
  return { event, message: event.message };
};

async function send(canonical: Uint8Array, options: { scenario?: TestScenario; attempt?: number; ctx?: ReturnType<typeof context>; invoice?: string } = {}) {
  const ctx = options.ctx ?? context();
  const submission = await prepared(ctx, canonical, options.invoice ?? 'inv_01SANDBOX', options.attempt ?? 1);
  const outcome = await sandboxProvider.submit(submission, options.scenario ? { test_scenario: options.scenario } : {}, ctx);
  return { ctx, submission, outcome };
}

/** The core's side: a new attempt, the submit outcome, then every event (due or not: the tests jump the clock). */
function attemptFrom(outcome: SubmitOutcome, number = 1, base: TransmissionAttempt = newAttempt({ invoice_id: 'inv_01SANDBOX', number, adapter: 'sandbox', now: RECEIVED })) {
  const after = applySubmitOutcome(base, outcome, RECEIVED);
  return (outcome.kind === 'accepted' ? outcome.events ?? [] : []).reduce((attempt: TransmissionAttempt, event: ProviderEvent) => applyEvent(attempt, event), after);
}

describe('the sandbox: magic recipient codes (API-07)', () => {
  it('RC00000 → RC: a schema-valid RicevutaConsegna with the Hash of the transmitted file, delivered at once', async () => {
    const { ctx, submission, outcome } = await send(render());
    const { event, message } = messageOf(outcome);
    expect(message.type).toBe('RC');
    expect(event.occurred_at).toBe(RECEIVED.toISOString());
    const xml = new TextDecoder().decode(await ctx.artifacts.get(message.xml));
    expect((await validateXsd(xml, 'receipts-b2b-1.0')).valid).toBe(true);
    expect(xml).toContain(`<Hash>${submission.prepared.sha256}</Hash>`);
    expect(xml).toContain('<DataOraRicezione>2026-12-01T10:00:00.000+01:00</DataOraRicezione>');
    expect(xml).toContain('<Codice>RC00000</Codice>');
    expect(message.file_name).toBe(submission.file_name!.replace('.xml', '_RC_001.xml'));
    expect(message.sdi_id).toBe(await sandboxSdiId('inv_01SANDBOX', 1));
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', delivered_at: RECEIVED.toISOString() });
  });

  it('NS00423 → NS with the official description from the Elenco controlli', async () => {
    const { outcome } = await send(render(business({ delivery: { recipient_code: 'NS00423' } })));
    const { message } = messageOf(outcome);
    expect(message.type).toBe('NS');
    expect(message.errors).toEqual([{ code: '00423', description: '2.2.1.11 <PrezzoTotale> non calcolato secondo le regole definite nelle specifiche tecniche', hint: expect.stringContaining('prezzo totale') }]);
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'rejected', fiscal_issuance: 'not_issued', errors: [{ code: '00423' }] });
  });

  it('MC00000 → MC: not delivered, fiscal_issuance=issued, available in the AdE area', async () => {
    const { ctx, outcome } = await send(render(business({ delivery: { recipient_code: 'MC00000' } })));
    const { message } = messageOf(outcome);
    expect(message).toMatchObject({ type: 'MC', available_on: '2026-12-01' });
    expect((await validateXsd(await ctx.artifacts.get(message.xml), 'receipts-b2b-1.0')).valid).toBe(true);
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued', available_on: '2026-12-01' });
  });

  it('TF00000 → the provider refuses synchronously: transmission_failed, and a new attempt is allowed', async () => {
    const { outcome } = await send(render(business({ delivery: { recipient_code: 'TF00000' } })));
    expect(outcome).toMatchObject({ kind: 'rejected', issues: [{ code: 'sandbox_transmission_failure', source: 'provider' }] });
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'transmission_failed', fiscal_issuance: 'not_issued' });
  });

  it('SL00000 → delivered after 48 hours of sandbox clock', async () => {
    const { outcome } = await send(render(business({ delivery: { recipient_code: 'SL00000' } })));
    expect(messageOf(outcome).event.occurred_at).toBe('2026-12-03T09:00:00.000Z');
  });

  it('NS with a code SdI does not use is a plain recipient code (never an invented SdI code)', async () => {
    expect(sandboxMeaning('test', 'NS99999')).toEqual({ kind: 'none' });
    expect(messageOf((await send(render(business({ delivery: { recipient_code: 'NS99999' } })))).outcome).message.type).toBe('RC');
  });
});

describe('the sandbox: scenario matrix (recipient code × test_scenario → status)', () => {
  const rows: [string, TestScenario | undefined, string, string, string[]][] = [
    ['RC00000', undefined, 'delivered', 'issued', []],
    ['MC00000', undefined, 'not_delivered', 'issued', []],
    ['NS00423', undefined, 'rejected', 'not_issued', ['00423']],
    ['NS00311', undefined, 'rejected', 'not_issued', ['00311']],
    ['TF00000', undefined, 'transmission_failed', 'not_issued', []],
    ['SL00000', undefined, 'delivered', 'issued', []],
    ['ABC1234', undefined, 'delivered', 'issued', []],
    ['RC00000', { outcome: 'MC' }, 'not_delivered', 'issued', []],
    ['MC00000', { outcome: 'NS', errors: ['00404'] }, 'rejected', 'not_issued', ['00404']],
    ['NS00423', { outcome: 'RC', delay: 'P1D' }, 'delivered', 'issued', []],
    ['RC00000', { outcome: 'TF' }, 'transmission_failed', 'not_issued', []],
    [MAGIC_IDENTIFIERS.recipient_code, { outcome: 'RC' }, 'rejected', 'not_issued', ['00311']],
  ];
  it.each(rows)('%s with %j → %s (%s) %j', async (recipient_code, scenario, status, fiscal_issuance, codes) => {
    const { outcome } = await send(render(business({ delivery: { recipient_code } })), scenario ? { scenario } : {});
    const derived = deriveTransmission([attemptFrom(outcome)])!;
    expect([derived.status, derived.fiscal_issuance, (derived.errors ?? []).map(error => error.code)]).toEqual([status, fiscal_issuance, codes]);
  });
});

describe('the sandbox: magic identifiers behave like production', () => {
  it('the reserved P.IVA → NS 00305 (it passes the local checksum, as an unregistered number would)', async () => {
    const { outcome } = await send(render(business({ vat_number: MAGIC_IDENTIFIERS.vat_number })));
    expect(messageOf(outcome).message.errors!.map(error => error.code)).toEqual(['00305']);
    expect(messageOf(outcome).message.errors![0]!.description).toMatch(/^1\.4\.1\.1\.2 <IdCodice> non valido - \/FatturaElettronica\/.*\/IdCodice$/);
  });

  it('the reserved codice fiscale → 00306 for a private customer, 00324 next to a P.IVA', async () => {
    expect(messageOf((await send(render(privatePerson(MAGIC_IDENTIFIERS.tax_code)))).outcome).message.errors!.map(error => error.code)).toEqual(['00306']);
    expect(messageOf((await send(render(business({ tax_code: MAGIC_IDENTIFIERS.tax_code })))).outcome).message.errors!.map(error => error.code)).toEqual(['00324']);
  });

  it('the recipient code UNKNOWN → 00311', async () => {
    expect(messageOf((await send(render(business({ delivery: { recipient_code: MAGIC_IDENTIFIERS.recipient_code } })))).outcome).message.errors!.map(error => error.code)).toEqual(['00311']);
  });

  it('in live mode no look-alike means anything', () => {
    for (const value of ['RC00000', 'NS00423', 'MC00000', 'TF00000', 'SL00000', ...Object.values(MAGIC_IDENTIFIERS)]) expect(sandboxMeaning('live', value)).toEqual({ kind: 'none' });
    expect(sandboxMeaning('test', 'NS00423')).toEqual({ kind: 'recipient_code', scenario: { outcome: 'NS', errors: ['00423'] } });
  });
});

describe('the sandbox: the same validator as live, then the scenario', () => {
  it('rejects what SdI would reject, whatever the recipient code says (00403, a future date)', async () => {
    const ctx = context({ clock: () => new Date('2026-11-30T09:00:00Z') });
    const { outcome } = await send(render(), { ctx });
    expect(messageOf(outcome).message.errors!.map(error => error.code)).toEqual(['00403']);
  });

  it('reports only the file and format layer when that fails, as SdI stops there (00200)', async () => {
    const broken = new TextEncoder().encode(new TextDecoder().decode(render()).replace(/<Numero>7<\/Numero>/, '<Numero></Numero>'));
    const { outcome } = await send(broken);
    const errors = messageOf(outcome).message.errors!;
    expect(new Set(errors.map(error => error.code))).toEqual(new Set(['00200']));
    expect(errors[0]!.description).toMatch(/^File non conforme al formato - /);
  });

  it('test_scenario chooses the outcome, errors and delay of a valid file', async () => {
    const { outcome } = await send(render(), { scenario: { outcome: 'NS', errors: ['00404', '00102'], delay: 'PT2H' } });
    const { event, message } = messageOf(outcome);
    expect(message.errors!.map(error => error.code)).toEqual(['00404', '00102']);
    expect(event.occurred_at).toBe('2026-12-01T11:00:00.000Z');
  });

  it('{NS, [00404]} on attempt 2 after an RC on attempt 1: the status stays delivered, attempt 2 is a duplicate', async () => {
    const ctx = context();
    const canonical = render();
    const first = attemptFrom((await send(canonical, { ctx })).outcome, 1);
    const second = attemptFrom((await send(canonical, { ctx, attempt: 2, scenario: { outcome: 'NS', errors: ['00404'] } })).outcome, 2);
    expect(first.state).toBe('delivered');
    expect(second.state).toBe('rejected');
    expect(deriveTransmission([first, second])).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', best_attempt: 1, duplicates: [{ attempt: 2, of: 1 }] });
  });

  it('a resubmission of an accepted invoice gets a real 00404 from the simulated SdI registry', async () => {
    const ctx = context();
    const canonical = render();
    const first = attemptFrom((await send(canonical, { ctx })).outcome, 1);
    const again = (await send(canonical, { ctx, attempt: 2 })).outcome;
    expect(messageOf(again).message.errors!.map(error => error.code)).toEqual(['00404']);
    expect(deriveTransmission([first, attemptFrom(again, 2)])).toMatchObject({ status: 'delivered', duplicates: [{ attempt: 2, of: 1 }] });
  });

  it('after an NS the same number may be sent again (SdI ignores rejected files for 00404)', async () => {
    const ctx = context();
    const canonical = render();
    const first = (await send(canonical, { ctx, scenario: { outcome: 'NS', errors: ['00423'] } })).outcome;
    const second = (await send(canonical, { ctx, attempt: 2 })).outcome;
    expect(messageOf(second).message.type).toBe('RC');
    expect(deriveTransmission([attemptFrom(first, 1), attemptFrom(second, 2)])).toMatchObject({ status: 'delivered', best_attempt: 2, duplicates: [] });
  });

  it('is deterministic and idempotent: the same attempt sent twice gives the same file name, IdSdI and receipt', async () => {
    const ctx = context();
    const canonical = render();
    const submission = await prepared(ctx, canonical);
    const a = messageOf(await sandboxProvider.submit(submission, {}, ctx)).message;
    const b = messageOf(await sandboxProvider.submit(submission, {}, ctx)).message;
    expect(b).toEqual(a);
    expect((await prepared(context(), canonical)).file_name).toBe(submission.file_name);
    expect(submission.file_name).toMatch(/^IT[A-Z0-9]{11,16}_[0-9A-Za-z]{5}\.xml$/);
  });

  it('realistic speed delays the outcome by a fixed amount per attempt', async () => {
    const ctx = context({ sandbox: { registry: context().sandbox.registry, speed: 'realistic' } });
    const at = Date.parse(messageOf((await send(render(), { ctx })).outcome).event.occurred_at) - RECEIVED.getTime();
    expect(at).toBeGreaterThanOrEqual(5 * 60_000);
    expect(at).toBeLessThanOrEqual(6 * 3_600_000);
  });

  it('refuses to run outside test mode', async () => {
    const ctx = context();
    const submission = await prepared(ctx, render());
    await expect(sandboxProvider.submit(submission, {}, { ...ctx, mode: 'live' })).rejects.toThrow(SandboxModeError);
    await expect(sandboxProvider.prepare({ invoice_id: 'inv_1', attempt: 1, canonical: render() }, { ...ctx, mode: 'live' })).rejects.toThrow(SandboxModeError);
  });
});

describe('test_scenario and the sandbox clock', () => {
  it('accepts a scenario only in test, with official codes, NS-only errors and a delay of at most 30 days', () => {
    expect(parseTestScenario('test', { outcome: 'NS', errors: ['00404'], delay: 'PT2H' })).toEqual({ outcome: 'NS', errors: ['00404'], delay: 'PT2H' });
    expect(() => parseTestScenario('live', { outcome: 'RC' })).toThrow(TestScenarioError);
    for (const bad of [{ outcome: 'NS' }, { outcome: 'NS', errors: ['99999'] }, { outcome: 'RC', errors: ['00404'] }, { outcome: 'TF', delay: 'PT1H' }, { outcome: 'RC', delay: 'P31D' }, { outcome: 'RC', delay: '2h' }, { outcome: 'XX' }, { outcome: 'RC', extra: 1 }]) {
      expect(() => parseTestScenario('test', bad)).toThrow(TestScenarioError);
    }
  });

  it('parses ISO 8601 durations', () => {
    expect(parseDuration('PT2H')).toBe(7_200_000);
    expect(parseDuration('P1DT30M')).toBe(88_200_000);
    expect(parseDuration('P2W')).toBe(1_209_600_000);
    for (const bad of ['P', 'PT', 'P1DT', '1D', 'P1Y', 'PT1.5H']) expect(() => parseDuration(bad)).toThrow(RangeError);
  });

  it('only moves forward', () => {
    const real = new Date('2026-12-01T09:00:00Z');
    const later = advanceSandboxClock(SANDBOX_CLOCK_START, real, { by: 'P15D' });
    expect(sandboxNow(later, real).toISOString()).toBe('2026-12-16T09:00:00.000Z');
    expect(sandboxNow(advanceSandboxClock(later, real, { to: '2026-12-20T00:00:00Z' }), real).toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(() => advanceSandboxClock(later, real, { to: '2026-12-02T00:00:00Z' })).toThrow(RangeError);
  });
});
