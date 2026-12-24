import { z } from 'zod';
import { COMPANY_ID } from '../repo/index.js';
import { actorSchema, digestOf } from './commercial.js';
import { draftId, sourceId } from './foreign-schemas.js';
import { digest } from './invoice-files.js';

export const MAX_SIMULATIONS = 20;
const attempt = z.int().min(1).max(MAX_SIMULATIONS);
const choice = {
  review_sha256: digest, attempt,
  outcome: z.enum(['NS', 'RC', 'MC']).describe('Independent exercise. NS simulates rejection, RC delivery, MC non-delivery.'),
};
const context = {
  company: z.string().regex(COMPANY_ID), livemode: z.literal(false), self_invoice: draftId, foreign_purchase: sourceId,
};
const scenario = {
  object: z.literal('self_invoice_simulation'), ...context, ...choice,
  simulated: z.literal(true), actor: actorSchema, created: z.iso.datetime(),
  test_year: z.int().min(2000).max(2999), test_number: z.string().regex(/^TEST-AF\/[1-9]\d{0,8}$/),
  xml: z.object({ test_marker: z.literal(true), bytes: z.int().positive(), sha256: digest, schemas: z.array(z.string()).min(1) }),
};
export const trialFields = z.object(scenario);
export const entry = trialFields.extend({ simulation_sha256: digest });
export const page = z.object({
  object: z.literal('self_invoice_simulations'), ...context, review_sha256: digest, next_attempt: attempt.nullable(),
  data: z.array(entry).max(MAX_SIMULATIONS),
});
export type Simulation = z.output<typeof entry>;
export type History = z.output<typeof page>;

const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const ids = { company: 'cmp_' + suffix, livemode: false, foreign_purchase: 'fpu_' + suffix, self_invoice: 'sinv_' + suffix };
const sample = { review_sha256: 'a'.repeat(64), attempt: 1, outcome: 'NS' };
const fields = trialFields.parse({
  ...ids, object: 'self_invoice_simulation', ...sample, simulated: true, actor: { type: 'user', id: 'demo' },
  created: '2026-12-03T09:00:00.000Z', test_year: 2026, test_number: 'TEST-AF/1',
  xml: { test_marker: true, bytes: 2846, sha256: 'b'.repeat(64), schemas: ['fatturapa-1.2.3'] },
});
const first = { ...fields, simulation_sha256: digestOf(fields) };
export const request = z.strictObject({ ...choice, simulation_only: z.literal(true) })
  .meta({ id: 'SelfInvoiceSimulationRequest', examples: [{ ...sample, simulation_only: true }] });
export const simulation = entry.meta({ id: 'SelfInvoiceSimulation', examples: [first] });
export const history = page.meta({ id: 'SelfInvoiceSimulationHistory', examples: [
  { object: 'self_invoice_simulations', ...ids, review_sha256: sample.review_sha256, next_attempt: 2, data: [first] },
] });
export type Command = z.output<typeof request>;
