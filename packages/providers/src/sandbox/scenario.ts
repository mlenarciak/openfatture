/**
 * The per-send `test_scenario` (plan §2.2) and the sandbox clock.
 *
 * - `test_scenario` is `{ outcome: RC | MC | NS | TF, errors?, delay? }`, accepted **only in test**
 *   (`parseTestScenario` refuses it in live). `errors` (NS only) are official SdI error codes, 1 to 200 as a
 *   RicevutaScarto allows; `delay` is an ISO 8601 duration of at most 30 days from reception to the outcome. TF is a
 *   synchronous provider failure, so it takes no delay. A refusal carries stable codes with JSON pointers and IT/EN
 *   messages (`TEST_SCENARIO_ISSUES`): the API answers 422 with them.
 * - The sandbox clock is per company (`CMP#<cmp>#test`, `CLOCK`): an offset from real time that only moves forward,
 *   like a Stripe test clock, and at most 10 years ahead. The test helpers advance it (`by` a duration or `to` an RFC
 *   3339 instant); delays, the 48-hour `SL00000` and, from PR-35, the scheduled jobs of test mode run on it. The core
 *   writes a new offset only if it is not smaller than the stored one (a conditional write), so two concurrent
 *   advances never move it back.
 */
import type { BilingualText } from '@openfatture/domain';
import { isSdiErrorCode } from '@openfatture/fatturapa/sdi-codes';
import { z } from 'zod';
import type { Mode, TestScenario } from '../contract.js';

const DURATION = /^P(?:(\d{1,4})W)?(?:(\d{1,4})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/;
/** The JSON Schema pattern of the durations `parseDuration` reads (it also refuses `P` and a trailing `T`). */
export const DURATION_PATTERN = '^P(?!$)(\\d{1,4}W)?(\\d{1,4}D)?(T(?=\\d)(\\d{1,5}H)?(\\d{1,6}M)?(\\d{1,7}S)?)?$';

/** An ISO 8601 duration of weeks, days, hours, minutes and seconds (`P2D`, `PT2H`, `P1DT30M`), in milliseconds. */
export function parseDuration(value: string): number {
  const match = DURATION.exec(value);
  if (!match || value === 'P' || value.endsWith('T')) throw new RangeError(`Not an ISO 8601 duration in weeks, days, hours, minutes or seconds: ${value}`);
  const [w, d, h, m, s] = match.slice(1).map(part => Number(part ?? 0)) as [number, number, number, number, number];
  return ((((w * 7 + d) * 24 + h) * 60 + m) * 60 + s) * 1000;
}

export const MAX_SCENARIO_DELAY_MS = 30 * 24 * 3600 * 1000;

const t = (it: string, en: string): BilingualText => ({ it, en });

/** The codes a refused `test_scenario` carries, with their messages. */
export const TEST_SCENARIO_ISSUES = Object.freeze({
  'test_scenario.not_allowed_in_live': t('test_scenario è ammesso solo in modalità test.', 'test_scenario is allowed in test mode only.'),
  'test_scenario.invalid': t('test_scenario deve essere un oggetto con outcome (obbligatorio), errors e delay.', 'test_scenario must be an object with outcome (required), errors and delay.'),
  'test_scenario.unknown_field': t('Campo non previsto in test_scenario: sono ammessi solo outcome, errors e delay.', 'Unexpected field in test_scenario: only outcome, errors and delay are allowed.'),
  'test_scenario.outcome_invalid': t('outcome deve essere RC, MC, NS o TF.', 'outcome must be RC, MC, NS or TF.'),
  'test_scenario.errors_required': t('Con outcome NS, errors deve contenere almeno un codice di errore SdI.', 'With outcome NS, errors must hold at least one SdI error code.'),
  'test_scenario.errors_only_with_ns': t('errors è ammesso solo con outcome NS.', 'errors is allowed with outcome NS only.'),
  'test_scenario.errors_invalid': t('errors deve essere un elenco di codici di 5 cifre tra virgolette, per esempio ["00404"].', 'errors must be a list of 5-digit codes in quotes, for example ["00404"].'),
  'test_scenario.errors_count': t('errors deve contenere da 1 a 200 codici.', 'errors must hold 1 to 200 codes.'),
  'test_scenario.unknown_sdi_code': t('Il codice non è tra quelli usati dallo SdI: GET /v1/meta/sandbox li elenca.', 'The code is not one SdI uses: GET /v1/meta/sandbox lists them.'),
  'test_scenario.delay_invalid': t('delay deve essere una durata ISO 8601 in settimane, giorni, ore, minuti o secondi (senza anni né mesi), per esempio PT2H o P1D.', 'delay must be an ISO 8601 duration in weeks, days, hours, minutes or seconds (no years or months), for example PT2H or P1D.'),
  'test_scenario.delay_too_long': t('delay può essere al massimo P30D.', 'delay can be at most P30D.'),
  'test_scenario.no_delay_with_tf': t('delay non è ammesso con outcome TF: il provider rifiuta subito.', 'delay is not allowed with outcome TF: the provider refuses at once.'),
} satisfies Record<string, BilingualText>);
export type TestScenarioIssueCode = keyof typeof TEST_SCENARIO_ISSUES;

export interface TestScenarioIssue {
  readonly code: TestScenarioIssueCode;
  /** From the request body: `/test_scenario/errors/0`; an unexpected field points at itself. */
  readonly pointer: string;
  readonly message: BilingualText;
  /** `minimum`/`maximum` for counts and delays, `value` for an unknown code. */
  readonly params?: Readonly<Record<string, unknown>>;
}

const SDI_CODE_PATTERN = /^\d{5}$/;

export const testScenarioSchema = z.object({
  outcome: z.enum(['RC', 'MC', 'NS', 'TF']).meta({ description: 'The SdI outcome to simulate: RC delivered, MC not delivered, NS rejected, TF transmission failure at the provider.', examples: ['NS'] }),
  errors: z.array(z.string().regex(SDI_CODE_PATTERN).refine(isSdiErrorCode, { message: 'test_scenario.unknown_sdi_code' }).meta({ description: 'An official SdI error code.', examples: ['00404'] }))
    .min(1).max(200).optional()
    .meta({ description: 'NS only: official SdI error codes (GET /v1/meta/sandbox lists them).', examples: [['00404']] }),
  delay: z.string().regex(new RegExp(DURATION_PATTERN), { message: 'test_scenario.delay_invalid' })
    .refine(value => !DURATION.test(value) || value === 'P' || value.endsWith('T') || parseDuration(value) <= MAX_SCENARIO_DELAY_MS, { message: 'test_scenario.delay_too_long' }).optional()
    .meta({ description: 'ISO 8601 duration on the sandbox clock from reception to the outcome, at most P30D; not with TF.', format: 'duration', examples: ['PT2H'] }),
}).strict().superRefine((scenario, context) => {
  if (scenario.outcome === 'NS' && !scenario.errors) context.addIssue({ code: 'custom', path: ['errors'], message: 'test_scenario.errors_required' });
  if (scenario.outcome !== 'NS' && scenario.errors) context.addIssue({ code: 'custom', path: ['errors'], message: 'test_scenario.errors_only_with_ns' });
  if (scenario.outcome === 'TF' && scenario.delay) context.addIssue({ code: 'custom', path: ['delay'], message: 'test_scenario.no_delay_with_tf' });
}).meta({
  id: 'TestScenario', description: 'Test mode only: the outcome the sandbox simulates for this send.',
  examples: [{ outcome: 'NS', errors: ['00404'], delay: 'PT2H' }, { outcome: 'MC' }],
}) satisfies z.ZodType<TestScenario>;

type ZodIssue = z.ZodError['issues'][number];

const escapePointer = (part: PropertyKey) => String(part).replace(/~/g, '~0').replace(/\//g, '~1');
const pointerOf = (path: readonly PropertyKey[]) => ['/test_scenario', ...path.map(escapePointer)].join('/');

function issuesOf(entry: ZodIssue, value: unknown): TestScenarioIssue[] {
  if (entry.code === 'unrecognized_keys') return entry.keys.map(key => issue('test_scenario.unknown_field', pointerOf([key])));
  const [field, index] = entry.path;
  const at = pointerOf(entry.path);
  const code = entry.message in TEST_SCENARIO_ISSUES ? entry.message as TestScenarioIssueCode : undefined;
  if (code === 'test_scenario.delay_too_long') return [issue(code, at, { maximum: 'P30D' })];
  if (code && code !== 'test_scenario.unknown_sdi_code') return [issue(code, at)];
  if (field === 'outcome') return [issue('test_scenario.outcome_invalid', at)];
  if (field === 'errors') {
    if (entry.code === 'too_small' || entry.code === 'too_big') return [issue('test_scenario.errors_count', at, { minimum: 1, maximum: 200 })];
    if (index === undefined || typeof (value as { errors?: unknown[] }).errors?.[index as number] !== 'string') return [issue('test_scenario.errors_invalid', pointerOf(['errors']))];
    return [issue('test_scenario.unknown_sdi_code', at, { value: (value as { errors: unknown[] }).errors[index as number] })];
  }
  if (field === 'delay') return [issue('test_scenario.delay_invalid', at)];
  return [issue('test_scenario.invalid', at)];
}

export class TestScenarioError extends Error {
  constructor(readonly issues: readonly TestScenarioIssue[]) {
    super(`test_scenario refused: ${issues.map(entry => entry.code).join(', ')}`);
    this.name = 'TestScenarioError';
  }
}

const issue = (code: TestScenarioIssueCode, pointer: string, params?: Readonly<Record<string, unknown>>): TestScenarioIssue => ({ code, pointer, message: TEST_SCENARIO_ISSUES[code], ...(params ? { params } : {}) });

/** Validates a `test_scenario`; refuses any scenario in live mode. */
export function parseTestScenario(mode: Mode, value: unknown): TestScenario {
  if (mode !== 'test') throw new TestScenarioError([issue('test_scenario.not_allowed_in_live', '/test_scenario')]);
  const parsed = testScenarioSchema.safeParse(value);
  if (!parsed.success) {
    const issues = new Map(parsed.error.issues.flatMap(entry => issuesOf(entry, value)).map(entry => [`${entry.code} ${entry.pointer}`, entry]));
    throw new TestScenarioError([...issues.values()]);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------------------------
// The sandbox clock
// ---------------------------------------------------------------------------------------------

/** The sandbox clock of a company: how far it runs ahead of real time. */
export interface SandboxClockState {
  readonly offset_ms: number;
}
export const SANDBOX_CLOCK_START: SandboxClockState = Object.freeze({ offset_ms: 0 });
/** The clock runs at most 10 years ahead of real time. */
export const MAX_CLOCK_OFFSET_MS = 3_653 * 24 * 3600 * 1000;

export class SandboxClockError extends Error {
  constructor(readonly reason: 'invalid_duration' | 'invalid_instant' | 'backwards' | 'too_far' | 'invalid_state') {
    super(`Sandbox clock: ${reason}`);
    this.name = 'SandboxClockError';
  }
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** An RFC 3339 instant with a real calendar date (`2027-02-30` is refused, not rolled over). */
function parseInstant(value: string): number {
  const match = RFC3339.exec(value);
  if (!match) return Number.NaN;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return Number.NaN;
  return Date.parse(value);
}

/** The sandbox clock's time. A corrupt offset is refused rather than used. */
export function sandboxNow(state: SandboxClockState, real: Date = new Date()): Date {
  if (!Number.isFinite(state.offset_ms) || state.offset_ms < 0 || state.offset_ms > MAX_CLOCK_OFFSET_MS) throw new SandboxClockError('invalid_state');
  return new Date(real.getTime() + state.offset_ms);
}

/** Moves the clock forward `by` an ISO 8601 duration or `to` an RFC 3339 instant; never backwards, never past 10 years ahead. */
export function advanceSandboxClock(state: SandboxClockState, real: Date, move: { readonly by: string } | { readonly to: string }): SandboxClockState {
  const now = sandboxNow(state, real).getTime();
  let target: number;
  if ('by' in move) {
    try {
      target = now + parseDuration(move.by);
    } catch {
      throw new SandboxClockError('invalid_duration');
    }
  } else {
    target = parseInstant(move.to);
    if (!Number.isFinite(target)) throw new SandboxClockError('invalid_instant');
  }
  if (target < now) throw new SandboxClockError('backwards');
  if (target - real.getTime() > MAX_CLOCK_OFFSET_MS) throw new SandboxClockError('too_far');
  return { offset_ms: target - real.getTime() };
}
