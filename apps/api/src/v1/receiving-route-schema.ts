import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID } from '../repo/index.js';

const company = z.string().regex(COMPANY_ID);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const code = z.string().regex(/^[A-Z0-9]{7}$/).refine(value => !['0000000', 'XXXXXXX'].includes(value));
const vat = z.string().regex(/^\d{11}$/);
const instant = z.iso.datetime();
const observation = z.enum(['registered', 'elsewhere', 'none']).describe(
  'Owner checked the portal for this VAT number. Registered means the displayed channel matches, elsewhere means another address, none means no address was registered.',
);
const request = {
  route_token: digest.describe('Token of the route and latest observation just reviewed.'),
  vat_number: vat, recipient_code: code.describe('Copy the expected OpenFatture code even for a mismatch. Never submit the other address.'),
  observation, checked_on: civilDateSchema.describe('Date the owner checked the portal in Rome, on or after activation and no later than today.'),
  evidence_sha256: digest.describe('SHA-256 of the private, locally retained portal evidence. No file or access credential is submitted.'),
};
const create = {
  route_token: 'a'.repeat(64), vat_number: '20150261996', recipient_code: 'XY123AB', observation: 'registered',
  checked_on: '2026-12-05', evidence_sha256: 'b'.repeat(64), portal_reviewed: true,
};
export const registrationInput = z.strictObject({ ...request, portal_reviewed: z.literal(true) })
  .meta({ id: 'ReceivingRegistrationRequest', examples: [create] });
export type RegistrationInput = z.output<typeof registrationInput>;
const example = {
  object: 'receiving_registration', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: true, version: 1,
  recorded_at: '2026-12-05T12:00:00.000Z', recorded_by: 'owner', channel_revision: 'c'.repeat(64),
  ...create,
};
export const registration = z.object({
  object: z.literal('receiving_registration'), company, livemode: z.literal(true),
  version: z.int().positive(), recorded_at: instant, recorded_by: z.string().min(1), channel_revision: digest,
  ...registrationInput.shape,
}).meta({ id: 'ReceivingRegistration', examples: [example] });
export type Registration = z.output<typeof registration>;
export const registrations = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(registration),
}).meta({ id: 'ReceivingRegistrationList', examples: [{ object: 'list', data: [example], has_more: false, next_cursor: null }] });

export const route = z.object({
  object: z.literal('receiving_route'), company, livemode: z.boolean(),
  state: z.enum(['simulation', 'inactive', 'suspended', 'unavailable', 'ready']).describe(
    'Ready means an active verified buyer binding and a configured OpenFatture receiving channel. No external portal lookup or test delivery is implied.',
  ),
  profile_vat_number: vat, profile_version: z.int().positive(), effective_vat_number: vat.nullable(),
  recipient_code: code.nullable().describe('Shown only for an active production route. It does not identify a company by itself.'),
  verified_at: instant.nullable(), activated_at: instant.nullable(), activation_evidence_recorded: z.boolean(),
  registration: z.enum(['not_applicable', 'unknown', 'registered', 'elsewhere', 'none', 'stale']).describe(
    'An owner observation. Stale means the last observation is for a different or unavailable channel revision.',
  ),
  checked_on: civilDateSchema.nullable(), registration_version: z.int().nonnegative(),
  route_token: digest,
}).meta({ id: 'ReceivingRoute', examples: [{
  object: 'receiving_route', company: example.company, livemode: true, state: 'ready', profile_vat_number: create.vat_number,
  profile_version: 1, effective_vat_number: create.vat_number, recipient_code: create.recipient_code,
  verified_at: '2026-12-01T10:00:00.000Z', activated_at: '2026-12-01T10:00:00.000Z',
  activation_evidence_recorded: true, registration: 'registered', checked_on: create.checked_on, registration_version: 1,
  route_token: 'd'.repeat(64),
}] });
export type Route = z.output<typeof route>;
