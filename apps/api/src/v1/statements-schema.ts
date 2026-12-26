import { z } from 'zod';
import { amountSchema, civilDateSchema, decimalToUnits } from '@openfatture/domain';
import { COMPANY_ID, listQuerySchema } from '../repo/index.js';
import { canonical } from './canonical.js';
import { digest, sha256 } from './invoice-files.js';
import { period } from './period-schema.js';

export const movementId = z.string().regex(/^stm_[0-9A-HJKMNP-TV-Z]{26}$/);
export const statementActor = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
export const statementVersion = z.int().nonnegative().max(999_999_999_999);
export const positiveAmount = amountSchema.refine(value => decimalToUnits(value, 'amount') > 0n);
const account = z.string().regex(/^[a-z][a-z0-9-]{0,11}$/).describe('Short stable account alias in this company. Never supply an IBAN, name, or account number.');
export const direction = z.enum(['credit', 'debit']).describe('Credit adds funds to the account. Debit removes funds.');
const state = z.enum(['unmatched', 'partial', 'matched', 'excluded']);
const attributes = {
  account, reference_sha256: digest.describe('SHA-256 of a stable, opaque entry ID, distinct even on two equal bookings. Never use a row number or the amount alone.'),
  evidence_sha256: digest.describe('SHA-256 of the privately retained statement. Never upload the original.'),
  date: civilDateSchema.describe('Booking day of a posted movement, no later than today in Rome.'),
  direction, amount: positiveAmount, currency: z.literal('EUR'),
};
export const exampleInput = { account: 'main', reference_sha256: 'a'.repeat(64), evidence_sha256: 'b'.repeat(64),
  date: '2026-12-01', direction: 'credit', amount: '40.00', currency: 'EUR' };
export const movementInput = z.strictObject(attributes).meta({ id: 'StatementMovementRequest', examples: [exampleInput] });
const sample = {
  object: 'statement_movement', ...exampleInput, id: 'stm_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
  livemode: false, actor: { type: 'user', id: 'owner' }, created: '2026-12-01T10:00:00.000Z',
  state: 'unmatched', matched: '0.00', remaining: '40.00', version: 0, previous_sha256: null,
};
export const exampleMovement = { ...sample, review_sha256: sha256(canonical(sample)) };
export const movement = z.object({
  object: z.literal('statement_movement'), id: movementId, company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  ...attributes, actor: statementActor, created: z.iso.datetime(), state, matched: amountSchema, remaining: amountSchema,
  version: statementVersion, previous_sha256: digest.nullable(), review_sha256: digest.describe('SHA-256 of canonical JSON for this movement, omitting review_sha256.'),
}).meta({ id: 'StatementMovement', examples: [exampleMovement] });
export const movementList = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(movement),
}).meta({ id: 'StatementMovementList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [exampleMovement] }] });
export const statementFilter = listQuerySchema.extend({
  account: account.optional(), period: period.optional(), direction: direction.optional(), state: state.optional(),
});
export type Movement = z.output<typeof movement>;
export type MovementInput = z.output<typeof movementInput>;
