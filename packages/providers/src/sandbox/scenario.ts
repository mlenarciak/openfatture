/**
 * The per-send `test_scenario` (plan §2.2) and the sandbox clock.
 *
 * - `test_scenario` is `{ outcome: RC | MC | NS | TF, errors?, delay? }`, accepted **only in test**
 *   (`parseTestScenario` refuses it in live). `errors` (NS only) are official SdI error codes, 1 to 200 as a
 *   RicevutaScarto allows; `delay` is an ISO 8601 duration of at most 30 days from reception to the outcome. TF is a
 *   synchronous provider failure, so it takes no delay.
 * - The sandbox clock is per company (`CMP#<cmp>#test`, `CLOCK`): an offset from real time that only moves forward,
 *   like a Stripe test clock. The test helpers advance it (`by` a duration or `to` an instant); delays, the 48-hour
 *   `SL00000` and, from PR-35, the scheduled jobs of test mode run on it.
 */
import { isSdiErrorCode } from '@openfatture/fatturapa';
import { z } from 'zod';
import type { Mode, TestScenario } from '../contract.js';

const DURATION = /^P(?:(\d{1,4})W)?(?:(\d{1,4})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/;

/** An ISO 8601 duration of weeks, days, hours, minutes and seconds (`P2D`, `PT2H`, `P1DT30M`), in milliseconds. */
export function parseDuration(value: string): number {
  const match = DURATION.exec(value);
  if (!match || value === 'P' || value.endsWith('T')) throw new RangeError(`Not an ISO 8601 duration: ${value}`);
  const [w, d, h, m, s] = match.slice(1).map(part => Number(part ?? 0)) as [number, number, number, number, number];
  return ((((w * 7 + d) * 24 + h) * 60 + m) * 60 + s) * 1000;
}

export const MAX_SCENARIO_DELAY_MS = 30 * 24 * 3600 * 1000;

const durationSchema = z.string().refine(value => {
  try {
    return parseDuration(value) <= MAX_SCENARIO_DELAY_MS;
  } catch {
    return false;
  }
}, { message: 'invalid_duration' });

export const testScenarioSchema = z.object({
  outcome: z.enum(['RC', 'MC', 'NS', 'TF']).meta({ description: 'The SdI outcome to simulate: RC delivered, MC not delivered, NS rejected, TF transmission failure at the provider.' }),
  errors: z.array(z.string().refine(isSdiErrorCode, { message: 'unknown_sdi_code' })).min(1).max(200).optional()
    .meta({ description: 'NS only: official SdI error codes, for example ["00404"].' }),
  delay: durationSchema.optional().meta({ description: 'ISO 8601 duration on the sandbox clock from reception to the outcome, at most P30D; not with TF.' }),
}).strict().superRefine((scenario, context) => {
  if (scenario.outcome === 'NS' && !scenario.errors) context.addIssue({ code: 'custom', path: ['errors'], message: 'errors_required' });
  if (scenario.outcome !== 'NS' && scenario.errors) context.addIssue({ code: 'custom', path: ['errors'], message: 'errors_only_with_ns' });
  if (scenario.outcome === 'TF' && scenario.delay) context.addIssue({ code: 'custom', path: ['delay'], message: 'no_delay_with_tf' });
}).meta({ id: 'TestScenario', description: 'Test mode only: the outcome the sandbox simulates for this send.' }) satisfies z.ZodType<TestScenario>;

export class TestScenarioError extends Error {
  constructor(readonly reason: 'live_mode' | 'invalid', readonly issues: z.ZodError['issues'] = []) {
    super(`test_scenario refused: ${reason}`);
    this.name = 'TestScenarioError';
  }
}

/** Validates a `test_scenario`; refuses any scenario in live mode. */
export function parseTestScenario(mode: Mode, value: unknown): TestScenario {
  if (mode !== 'test') throw new TestScenarioError('live_mode');
  const parsed = testScenarioSchema.safeParse(value);
  if (!parsed.success) throw new TestScenarioError('invalid', parsed.error.issues);
  return parsed.data;
}

/** The sandbox clock of a company: how far it runs ahead of real time. */
export interface SandboxClockState {
  readonly offset_ms: number;
}
export const SANDBOX_CLOCK_START: SandboxClockState = Object.freeze({ offset_ms: 0 });

export const sandboxNow = (state: SandboxClockState, real: Date = new Date()): Date => new Date(real.getTime() + state.offset_ms);

/** Moves the clock forward `by` a duration or `to` an instant; never backwards. */
export function advanceSandboxClock(state: SandboxClockState, real: Date, move: { readonly by: string } | { readonly to: string }): SandboxClockState {
  const now = sandboxNow(state, real).getTime();
  const target = 'by' in move ? now + parseDuration(move.by) : Date.parse(move.to);
  if (!Number.isFinite(target)) throw new RangeError('Not an instant');
  if (target < now) throw new RangeError('The sandbox clock only moves forward');
  return { offset_ms: target - real.getTime() };
}
