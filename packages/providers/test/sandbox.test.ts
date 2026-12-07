import { partySchema } from '@openfatture/domain';
import { validateXsd } from '@openfatture/fatturapa';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  advanceSandboxClock, applyEvent, applySubmitOutcome, deriveTransmission, isSandboxReceipt, MAGIC_IDENTIFIERS, MemorySandboxRegistry, newAttempt, parseDuration, parseTestScenario,
  SANDBOX_CLOCK_START, SANDBOX_MAGIC_VALUES, sameInvoice, SandboxClockError, sandboxMeaning, sandboxNow, sandboxProvider, sandboxSdiId, SandboxModeError, TestScenarioError, testScenarioSchema,
  type ProviderEvent, type SubmitOutcome, type TestScenario, type TransmissionAttempt,
} from '../src/index.js';
import { business, context, CUSTOMER_VAT, prepared, PRIVATE_TAX_CODE, privatePerson, RECEIVED, render } from './fixtures.js';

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
const codesOf = (outcome: SubmitOutcome) => messageOf(outcome).message.errors!.map(error => error.code);

async function send(canonical: Uint8Array, options: { scenario?: TestScenario; attempt?: number; ctx?: ReturnType<typeof context>; invoice?: string } = {}) {
  const ctx = options.ctx ?? context();
  const submission = await prepared(ctx, canonical, options.invoice ?? 'inv_01SANDBOX', options.attempt ?? 1);
  const outcome = await sandboxProvider.submit(submission, options.scenario ? { test_scenario: options.scenario } : {}, ctx);
  return { ctx, submission, outcome };
}

/** The core's side: a new attempt, the submit outcome, then every event (due or not: the tests jump the clock). */
function attemptFrom(outcome: SubmitOutcome, number = 1, preparedRef?: TransmissionAttempt['prepared']) {
  const base = { ...newAttempt({ invoice_id: 'inv_01SANDBOX', number, adapter: 'sandbox', now: RECEIVED }), ...(preparedRef ? { prepared: preparedRef } : {}) };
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
    expect(message.hash).toBe(submission.prepared.sha256);
    expect(xml).toContain('<DataOraRicezione>2026-12-01T10:00:00.000+01:00</DataOraRicezione>');
    expect(xml).toContain('<Codice>RC00000</Codice>');
    expect(isSandboxReceipt(xml) && isSandboxReceipt(xml.replace(/Algorithm="urn:openfatture:sandbox:unsigned"/, "Algorithm = 'urn:openfatture:sandbox:unsigned'"))).toBe(true);
    expect(message.file_name).toBe(submission.file_name!.replace('.xml', '_RC_001.xml'));
    expect(message.sdi_id).toBe(await sandboxSdiId('inv_01SANDBOX', 1));
    expect(deriveTransmission([attemptFrom(outcome, 1, submission.prepared)])).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', delivered_at: RECEIVED.toISOString() });
  });

  it('NS00423 → NS with the official description from the Elenco controlli, and a hint that says it is simulated', async () => {
    const { ctx, outcome } = await send(render(business({ delivery: { recipient_code: 'NS00423' } })));
    const { message } = messageOf(outcome);
    expect(message.type).toBe('NS');
    expect(message.errors).toEqual([{
      code: '00423', description: '2.2.1.11 <PrezzoTotale> non calcolato secondo le regole definite nelle specifiche tecniche', summary: { it: expect.any(String), en: expect.any(String) },
      hint: { it: expect.stringContaining('NS00423'), en: expect.stringContaining('NS00423') }, origin: 'recipient_code',
    }]);
    const xml = new TextDecoder().decode(await ctx.artifacts.get(message.xml));
    expect((await validateXsd(xml, 'receipts-b2b-1.0')).valid).toBe(true);
    expect(xml).toContain('<Descrizione>2.2.1.11 &lt;PrezzoTotale&gt; non calcolato secondo le regole definite nelle specifiche tecniche</Descrizione>');
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'rejected', fiscal_issuance: 'not_issued', errors: [{ code: '00423' }] });
  });

  it('MC00000 → MC: not delivered, fiscal_issuance=issued, available in the AdE area', async () => {
    const { ctx, outcome } = await send(render(business({ delivery: { recipient_code: 'MC00000' } })));
    const { message } = messageOf(outcome);
    expect(message).toMatchObject({ type: 'MC', available_at: '2026-12-01' });
    expect((await validateXsd(await ctx.artifacts.get(message.xml), 'receipts-b2b-1.0')).valid).toBe(true);
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued', available_at: '2026-12-01' });
  });

  it('TF00000 → the provider refuses synchronously: transmission_failed, with the reason, and a new attempt is allowed', async () => {
    const { outcome } = await send(render(business({ delivery: { recipient_code: 'TF00000' } })));
    expect(outcome).toMatchObject({ kind: 'rejected', issues: [{ code: 'sandbox_transmission_failure', source: 'provider', message: { it: expect.stringContaining('test_scenario') } }] });
    expect(deriveTransmission([attemptFrom(outcome)])).toMatchObject({ status: 'transmission_failed', fiscal_issuance: 'not_issued', issues: [{ code: 'sandbox_transmission_failure' }] });
  });

  it('SL00000 → delivered after 48 hours of sandbox clock', async () => {
    const { outcome } = await send(render(business({ delivery: { recipient_code: 'SL00000' } })));
    expect(messageOf(outcome).event.occurred_at).toBe('2026-12-03T09:00:00.000Z');
  });

  it('NS with a code SdI does not use is a plain recipient code (never an invented SdI code)', async () => {
    expect(sandboxMeaning('test', 'NS99999')).toEqual({ kind: 'look_alike' });
    expect(messageOf((await send(render(business({ delivery: { recipient_code: 'NS99999' } })))).outcome).message.type).toBe('RC');
  });

  it('routes like SdI without a magic value: 0000000 without a PEC address → MC; with one → RC', async () => {
    expect(messageOf((await send(render(privatePerson()))).outcome).message.type).toBe('MC');
    expect(messageOf((await send(render(business({ delivery: { none: true } })))).outcome).message.type).toBe('MC');
    expect(messageOf((await send(render(business({ delivery: { pec: 'cliente.sandbox@pec.example.it' } })))).outcome).message.type).toBe('RC');
  });
});

describe('the sandbox: scenario matrix (recipient code × test_scenario → status)', () => {
  const rows: [string, TestScenario | undefined, string, string, string[]][] = [
    ['RC00000', undefined, 'delivered', 'issued', []],
    ['MC00000', undefined, 'not_delivered', 'issued', []],
    ['NS00423', undefined, 'rejected', 'not_issued', ['00423']],
    ['NS00311', undefined, 'rejected', 'not_issued', ['00311']],
    ['NS00327', undefined, 'rejected', 'not_issued', ['00327']],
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
    const { ctx, outcome } = await send(render(business({ vat_number: MAGIC_IDENTIFIERS.vat_number })));
    const [error] = messageOf(outcome).message.errors!;
    expect(error).toMatchObject({ code: '00305', description: '1.4.1.1.2 <IdCodice> non valido', origin: 'registry', fatturapa_path: expect.stringMatching(/^\/FatturaElettronica\/.*\/IdCodice$/) });
    expect(codesOf(outcome)).toEqual(['00305']);
    expect(new TextDecoder().decode(await ctx.artifacts.get(messageOf(outcome).message.xml))).toContain('<Descrizione>1.4.1.1.2 &lt;IdCodice&gt; non valido - /FatturaElettronica/');
  });

  it('the reserved codice fiscale → 00306 for a private customer, 00324 next to an Italian P.IVA', async () => {
    expect(codesOf((await send(render(privatePerson(MAGIC_IDENTIFIERS.tax_code)))).outcome)).toEqual(['00306']);
    expect(codesOf((await send(render(business({ tax_code: MAGIC_IDENTIFIERS.tax_code })))).outcome)).toEqual(['00324']);
  });

  it('the recipient code UNKNOWN → 00311', async () => {
    expect(codesOf((await send(render(business({ delivery: { recipient_code: MAGIC_IDENTIFIERS.recipient_code } })))).outcome)).toEqual(['00311']);
  });

  it('in live mode no look-alike means anything', () => {
    for (const value of ['RC00000', 'NS00423', 'MC00000', 'TF00000', 'SL00000', 'RC00001', ...Object.values(MAGIC_IDENTIFIERS)]) expect(sandboxMeaning('live', value)).toEqual({ kind: 'none' });
    expect(sandboxMeaning('test', 'NS00423')).toEqual({ kind: 'recipient_code', scenario: { outcome: 'NS', errors: ['00423'] } });
    expect(sandboxMeaning('test', MAGIC_IDENTIFIERS.tax_code)).toEqual({ kind: 'identifier', field: 'tax_code', sdi_codes: ['00306', '00324'] });
    expect(sandboxMeaning('test', 'RC00001')).toEqual({ kind: 'look_alike' });
  });
});

describe('the sandbox reference data', () => {
  it('lists, for each magic value, only customer types whose API party has the field', () => {
    const address = { street: 'Via del Collaudo', street_number: '3', postal_code: '20121', city: 'Milano', province: 'MI' };
    const base: Record<string, Record<string, unknown>> = {
      it_business: { type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: CUSTOMER_VAT, address, delivery: { none: true } },
      it_entity: { type: 'it_entity', name: 'Associazione Sandbox', tax_code: CUSTOMER_VAT, address, delivery: { none: true } },
      it_individual: { type: 'it_individual', first_name: 'Giulia', last_name: 'Sandbox', tax_code: PRIVATE_TAX_CODE, address },
    };
    for (const magic of SANDBOX_MAGIC_VALUES) {
      for (const type of magic.applies_to) {
        const party = { ...base[type]!, ...(magic.field === 'customer.delivery.recipient_code' ? { delivery: { recipient_code: magic.value } } : { [magic.field.split('.').at(-1)!]: magic.value }) };
        expect(partySchema.safeParse(party).success, `${magic.value} on ${type}`).toBe(true);
      }
    }
    expect(partySchema.safeParse({ ...base.it_individual!, delivery: { recipient_code: 'RC00000' } }).success).toBe(false);
  });
});

describe('the sandbox: the same validator as live, then the scenario', () => {
  it('rejects what SdI would reject, whatever the recipient code says (00403, a future date)', async () => {
    const ctx = context({ clock: () => new Date('2026-11-30T09:00:00Z') });
    const { outcome } = await send(render(), { ctx });
    expect(codesOf(outcome)).toEqual(['00403']);
    expect(messageOf(outcome).message.errors![0]).toMatchObject({ origin: 'validator', hint: { it: expect.any(String), en: expect.any(String) } });
  });

  it('reports only the file and format layer when that fails, as SdI stops there (00200)', async () => {
    const broken = new TextEncoder().encode(new TextDecoder().decode(render()).replace(/<Numero>7<\/Numero>/, '<Numero></Numero>'));
    const { outcome } = await send(broken);
    const errors = messageOf(outcome).message.errors!;
    expect(new Set(errors.map(error => error.code))).toEqual(new Set(['00200']));
    expect(errors[0]).toMatchObject({ description: 'File non conforme al formato', detail: { it: expect.any(String), en: expect.any(String) } });
  });

  it('test_scenario chooses the outcome, errors and delay of a valid file', async () => {
    const { outcome } = await send(render(), { scenario: { outcome: 'NS', errors: ['00404', '00102'], delay: 'PT2H' } });
    const { event, message } = messageOf(outcome);
    expect(message.errors!.map(error => [error.code, error.origin])).toEqual([['00404', 'test_scenario'], ['00102', 'test_scenario']]);
    expect(event.occurred_at).toBe('2026-12-01T11:00:00.000Z');
  });

  it('{NS, [00404]} on attempt 2 after an RC on attempt 1: the status stays delivered, attempt 2 is a duplicate', async () => {
    const ctx = context();
    const canonical = render();
    const first = attemptFrom((await send(canonical, { ctx })).outcome, 1);
    const second = attemptFrom((await send(canonical, { ctx, attempt: 2, scenario: { outcome: 'NS', errors: ['00404'] } })).outcome, 2);
    expect(first.state).toBe('delivered');
    expect(second.state).toBe('rejected');
    expect(deriveTransmission([first, second])).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', best_attempt: 1, duplicates: [{ attempt: 2, of: 1, classification: 'duplicate_of_earlier_attempt' }] });
  });

  it('a resubmission of an accepted invoice gets a real 00404 from the simulated SdI, whatever the scenario', async () => {
    const ctx = context();
    const canonical = render();
    const first = attemptFrom((await send(canonical, { ctx })).outcome, 1);
    const again = (await send(canonical, { ctx, attempt: 2, scenario: { outcome: 'RC' } })).outcome;
    expect(codesOf(again)).toEqual(['00404']);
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

  it('keeps each company\'s memory apart: another company\'s file never causes a 00404', async () => {
    const registry = new MemorySandboxRegistry();
    const canonical = render();
    await send(canonical, { ctx: context({ sandbox: { company: 'cmp_A', registry } }) });
    expect(messageOf((await send(canonical, { ctx: context({ sandbox: { company: 'cmp_B', registry } }), invoice: 'inv_B', attempt: 1 })).outcome).message.type).toBe('RC');
  });

  it('serialises concurrent submissions of one number like SdI: one RC, one 00404', async () => {
    const ctx = context();
    const canonical = render();
    const [a, b] = await Promise.all([prepared(ctx, canonical, 'inv_01SANDBOX', 1), prepared(ctx, canonical, 'inv_01SANDBOX', 2)]);
    const outcomes = await Promise.all([sandboxProvider.submit(a, {}, ctx), sandboxProvider.submit(b, {}, ctx)]);
    expect(outcomes.map(outcome => messageOf(outcome).message.type).sort()).toEqual(['NS', 'RC']);
  });

  it('applies 00404 by year, or by full date when the new file has Art73 (whatever the held one had); TD04 only against TD04', () => {
    const held = { idempotency_key: 'k', received_at: RECEIVED.toISOString(), supplier: 'IT01879020517', number: '7', date: '2026-03-01', document_type: 'TD01', credit_note: false } as const;
    const candidate = { supplier: held.supplier, number: '7', date: '2026-11-30', document_type: 'TD01', credit_note: false, art73: false } as const;
    expect(sameInvoice(candidate, held)).toBe(true);
    expect(sameInvoice({ ...candidate, art73: true }, held)).toBe(false);
    expect(sameInvoice({ ...candidate, art73: true, date: '2026-03-01' }, held)).toBe(true);
    expect(sameInvoice({ ...candidate, date: '2027-03-01' }, held)).toBe(false);
    expect(sameInvoice({ ...candidate, document_type: 'TD04', credit_note: true }, held)).toBe(false);
    expect(sameInvoice({ ...candidate, document_type: 'TD04', credit_note: true }, { ...held, document_type: 'TD04', credit_note: true })).toBe(true);
  });

  it('is deterministic and idempotent: the same attempt gives the same file name, IdSdI and receipt bytes, later too', async () => {
    let now = RECEIVED;
    const ctx = context({ clock: () => now });
    const canonical = render();
    const submission = await prepared(ctx, canonical);
    const a = messageOf(await sandboxProvider.submit(submission, {}, ctx)).message;
    now = new Date('2026-12-01T12:00:00Z');
    const b = messageOf(await sandboxProvider.submit(submission, {}, ctx)).message;
    expect(b).toEqual(a);
    expect((await prepared(ctx, canonical)).file_name).toBe(submission.file_name);
    expect((await prepared(context(), canonical)).file_name).toBe(submission.file_name);
    expect(submission.file_name).toMatch(/^IT[A-Z0-9]{11,16}_[0-9A-Za-z]{5}\.xml$/);
  });

  it('realistic speed delays the outcome by a fixed amount per invoice', async () => {
    const ctx = context({ sandbox: { ...context().sandbox, speed: 'realistic' } });
    const at = Date.parse(messageOf((await send(render(), { ctx })).outcome).event.occurred_at) - RECEIVED.getTime();
    expect(at).toBeGreaterThanOrEqual(5 * 60_000);
    expect(at).toBeLessThanOrEqual(6 * 3_600_000);
  });

  it('refuses a batch before any lookup: the sandbox takes one invoice per file', async () => {
    const xml = new TextDecoder().decode(render()).replace(/(<FatturaElettronicaBody>[\s\S]*<\/FatturaElettronicaBody>)/, '$1$1');
    const ctx = context();
    const ref = await ctx.artifacts.put(new TextEncoder().encode(xml), 'application/xml');
    const outcome = await sandboxProvider.submit({ invoice_id: 'inv_1', attempt: 1, idempotency_key: 'inv_1:1', prepared: ref, file_name: 'IT01879020517_abc12.xml' }, {}, ctx);
    expect(outcome).toMatchObject({ kind: 'rejected', issues: [{ code: 'sandbox_batch_not_supported' }] });
  });

  it('refuses to run outside test mode, with a network port, or on a file without the test-mode marker', async () => {
    const ctx = context();
    const submission = await prepared(ctx, render());
    await expect(sandboxProvider.submit(submission, {}, { ...ctx, mode: 'live' })).rejects.toThrow(SandboxModeError);
    await expect(sandboxProvider.prepare({ invoice_id: 'inv_1', attempt: 1, canonical: render() }, { ...ctx, mode: 'live' })).rejects.toThrow(SandboxModeError);
    await expect(sandboxProvider.submit(submission, {}, { ...ctx, http: (async () => ({})) } as never)).rejects.toMatchObject({ reason: 'network_port' });
    await expect(sandboxProvider.prepare({ invoice_id: 'inv_1', attempt: 1, canonical: render(business(), { mode: 'live' }) }, ctx)).rejects.toMatchObject({ reason: 'unmarked_file' });
    const unmarked = await ctx.artifacts.put(render(business(), { mode: 'live' }), 'application/xml');
    await expect(sandboxProvider.submit({ ...submission, prepared: unmarked }, {}, ctx)).rejects.toMatchObject({ reason: 'unmarked_file' });
  });
});

describe('test_scenario and the sandbox clock', () => {
  const issuesOf = (mode: 'test' | 'live', value: unknown) => {
    try {
      parseTestScenario(mode, value);
    } catch (error) {
      if (error instanceof TestScenarioError) return error.issues.map(issue => [issue.code, issue.pointer]);
      throw error;
    }
    return [];
  };

  it('accepts a scenario only in test, with official codes, NS-only errors and a delay of at most 30 days', () => {
    expect(parseTestScenario('test', { outcome: 'NS', errors: ['00404'], delay: 'PT2H' })).toEqual({ outcome: 'NS', errors: ['00404'], delay: 'PT2H' });
    expect(issuesOf('live', { outcome: 'RC' })).toEqual([['test_scenario.not_allowed_in_live', '/test_scenario']]);
    expect(issuesOf('test', { outcome: 'NS' })).toEqual([['test_scenario.errors_required', '/test_scenario/errors']]);
    expect(issuesOf('test', { outcome: 'NS', errors: ['00404', '99999'] })).toEqual([['test_scenario.unknown_sdi_code', '/test_scenario/errors/1']]);
    expect(issuesOf('test', { outcome: 'NS', errors: [] })).toEqual([['test_scenario.errors_count', '/test_scenario/errors']]);
    expect(issuesOf('test', { outcome: 'RC', errors: ['00404'] })).toEqual([['test_scenario.errors_only_with_ns', '/test_scenario/errors']]);
    expect(issuesOf('test', { outcome: 'TF', delay: 'PT1H' })).toEqual([['test_scenario.no_delay_with_tf', '/test_scenario/delay']]);
    expect(issuesOf('test', { outcome: 'RC', delay: 'P31D' })).toEqual([['test_scenario.delay_too_long', '/test_scenario/delay']]);
    for (const delay of ['2h', 'P', 'PT', 'P1DT']) expect(issuesOf('test', { outcome: 'RC', delay })).toEqual([['test_scenario.delay_invalid', '/test_scenario/delay']]);
    expect(issuesOf('test', { outcome: 'XX' })).toEqual([['test_scenario.outcome_invalid', '/test_scenario/outcome']]);
    expect(issuesOf('test', { outcome: 'RC', extra: 1, 'a/b': 2 })).toEqual([['test_scenario.unknown_field', '/test_scenario/extra'], ['test_scenario.unknown_field', '/test_scenario/a~1b']]);
    expect(issuesOf('test', null)).toEqual([['test_scenario.invalid', '/test_scenario']]);
    expect(issuesOf('test', { outcome: 'NS', errors: '00404' })).toEqual([['test_scenario.errors_invalid', '/test_scenario/errors']]);
    expect(issuesOf('test', { outcome: 'NS', errors: [404] })).toEqual([['test_scenario.errors_invalid', '/test_scenario/errors']]);
    expect(issuesOf('test', { outcome: 'RC', delay: 'P1M' })).toEqual([['test_scenario.delay_invalid', '/test_scenario/delay']]);
    try {
      parseTestScenario('test', { outcome: 'NS', errors: ['4040'] });
    } catch (error) {
      expect((error as TestScenarioError).issues).toEqual([{ code: 'test_scenario.unknown_sdi_code', pointer: '/test_scenario/errors/0', message: { it: expect.any(String), en: expect.any(String) }, params: { value: '4040' } }]);
    }
  });

  it('publishes a JSON Schema with patterns and examples for the OpenAPI document', () => {
    const schema = (z.toJSONSchema(testScenarioSchema) as unknown as { $defs: { TestScenario: { properties: { errors: { items: { pattern: string } }; delay: { pattern: string; format: string } }; examples: unknown[] } } }).$defs.TestScenario;
    expect(schema.properties.errors.items.pattern).toBe('^\\d{5}$');
    expect(new RegExp(schema.properties.delay.pattern).test('PT2H') && !new RegExp(schema.properties.delay.pattern).test('PT')).toBe(true);
    expect(schema.properties.delay.format).toBe('duration');
    expect(schema.examples).toContainEqual({ outcome: 'NS', errors: ['00404'], delay: 'PT2H' });
  });

  it('parses ISO 8601 durations', () => {
    expect(parseDuration('PT2H')).toBe(7_200_000);
    expect(parseDuration('P1DT30M')).toBe(88_200_000);
    expect(parseDuration('P2W')).toBe(1_209_600_000);
    for (const bad of ['P', 'PT', 'P1DT', '1D', 'P1Y', 'PT1.5H']) expect(() => parseDuration(bad)).toThrow(RangeError);
  });

  it('only moves forward, at most 10 years ahead, to RFC 3339 instants', () => {
    const real = new Date('2026-12-01T09:00:00Z');
    const later = advanceSandboxClock(SANDBOX_CLOCK_START, real, { by: 'P15D' });
    expect(sandboxNow(later, real).toISOString()).toBe('2026-12-16T09:00:00.000Z');
    expect(sandboxNow(advanceSandboxClock(later, real, { to: '2026-12-20T00:00:00Z' }), real).toISOString()).toBe('2026-12-20T00:00:00.000Z');
    const reason = (move: { by: string } | { to: string }) => {
      try {
        advanceSandboxClock(later, real, move);
      } catch (error) {
        return error instanceof SandboxClockError ? error.reason : 'other';
      }
      return 'none';
    };
    expect(reason({ to: '2026-12-02T00:00:00Z' })).toBe('backwards');
    expect(reason({ to: '2026-12-20' })).toBe('invalid_instant');
    expect(reason({ to: '2027-02-30T00:00:00Z' })).toBe('invalid_instant');
    expect(() => sandboxNow({ offset_ms: Number.NaN }, real)).toThrow(SandboxClockError);
    expect(reason({ to: '+275760-09-13T00:00:00Z' })).toBe('invalid_instant');
    expect(reason({ by: '15d' })).toBe('invalid_duration');
    expect(reason({ by: 'P1Y' })).toBe('invalid_duration');
    expect(reason({ by: 'P9999W' })).toBe('too_far');
  });
});
