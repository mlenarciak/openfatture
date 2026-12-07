import type { PreSignUpTriggerEvent } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { CONSENT_DOCUMENTS, dynamoConsents, LEGAL_VERSION, romeDate, type ConsentRecord } from '../repo/consents.js';
import { dynamoInviteCodes, INVITE_CODE_CLIENT_CONFIG } from '../repo/invite-codes.js';
import disposableDomains from './disposable-domains.json';
import { inviteCodeHash, normaliseInviteCode } from './invite-codes.js';
import { normaliseLocale, rejectionMessage, type MessageLocale, type SignUpRejection } from './messages.js';

/**
 * The pre-sign-up trigger of `UsersV2` (plan §2.1.1, §4.7, PR-15; ADR-0019): sign-up stays invite-only.
 *
 * A self-service sign-up (`SignUp`) passes when it carries a valid invite code, whose use is consumed by a conditional
 * decrement, or, when the sign-up gate is open, without one. A platform activation link (PR-50) replaces the code, but
 * while the gate is `invite` only a link issued by an account an operator flagged `platform_pilot` does. Disposable
 * email domains are refused before any code is consumed. `AdminCreateUser` (an AWS administrator) always passes; there
 * is no federated provider, so `PreSignUp_ExternalProvider` is refused.
 *
 * The client sends the code and the link in `ClientMetadata` (or `ValidationData`) of `SignUp`: `invite_code`,
 * `activation_link`. Managed login cannot carry either, so a sign-up there is refused while the gate is closed.
 *
 * Every self-service sign-up also carries the versions of the legal texts the user accepted (PR-24, plan §2.1.1):
 * `terms_version`, `privacy_version` and `onerous_clauses_version` (the separate approval of the terms' onerous
 * clauses, so the terms version), as `legal/legal.json` dates them. Without all three, with one dated after today, or
 * with an onerous-clauses version other than the terms version, the sign-up is refused before any code is used; once it passes, they are recorded under the user's ID (the Cognito user name, which is the
 * `sub` in a pool with email usernames). The trigger does not check that they are current: the API compares them with
 * the published versions at sign-in and asks again (`GET /v1/me/consents`), so publishing a new text never needs an
 * Identity deploy. Cognito gives the trigger no client address, so these records carry no IP hash. A
 * rejection message is `[<code>] <text>`, in the user's `locale` or in Italian and English when it is unknown; Cognito
 * wraps it (`PreSignUp failed with error [<code>] <text>.`), so clients find the code with `rejectionCode`.
 * Nothing about the user is logged.
 */
export type SignUpGate = 'invite' | 'open';
export interface ActivationLink { issuerPlatformPilot: boolean }

export interface PreSignUpDeps {
  gate: SignUpGate;
  /**
   * Consumes one use of the code with this sha256 for this sign-up (the Cognito user name); false when it is unknown,
   * used up or expired. A retry of the same sign-up gets true again without a second use.
   */
  consumeInviteCode(hash: string, now: Date, consumer: string): Promise<boolean>;
  /** Records the user's acceptance of the legal texts; a retry of the same sign-up records nothing new. */
  recordConsents(subject: string, records: readonly ConsentRecord[]): Promise<void>;
  /** Verifies an activation-link token (PR-50); undefined when it is not a valid, unused link. */
  resolveActivationLink(token: string): Promise<ActivationLink | undefined>;
  now(): Date;
}

export class SignUpRejected extends Error {
  constructor(readonly code: SignUpRejection, locale: MessageLocale | undefined) {
    super(rejectionMessage(code, locale));
    this.name = 'SignUpRejected';
  }
}

const DISPOSABLE = new Set<string>(disposableDomains);
/** The domain or any parent domain is on the vendored disposable-domain list (disposable-domains.json, CC0). */
export function isDisposableDomain(domain: string): boolean {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.');
  return labels.some((_, index) => index < labels.length - 1 && DISPOSABLE.has(labels.slice(index).join('.')));
}

export function signUpGate(value: string | undefined): SignUpGate {
  if (value === 'invite' || value === 'open') return value;
  throw new Error('SIGNUP_GATE must be invite or open');
}

/**
 * The acceptance a sign-up declares: `terms_version`, `privacy_version` and `onerous_clauses_version` (equal to the
 * terms version), each a date no later than today in Europe/Rome (a version not yet published cannot have been read);
 * undefined otherwise.
 */
export function signUpConsents(input: Record<string, unknown>, now: Date): ConsentRecord[] | undefined {
  const today = romeDate(now), accepted_at = now.toISOString();
  const records = CONSENT_DOCUMENTS.map(document => ({ document, version: input[`${document}_version`], accepted_at, source: 'sign_up' as const }));
  const valid = records.every(record => typeof record.version === 'string' && LEGAL_VERSION.test(record.version) && record.version <= today);
  // The approval is of the onerous clauses of the terms being accepted, so it carries the same version.
  return valid && input.onerous_clauses_version === input.terms_version ? records as ConsentRecord[] : undefined;
}

/** No activation link exists before PR-50, so every token is refused. */
export const noActivationLinks: PreSignUpDeps['resolveActivationLink'] = async () => undefined;

export async function preSignUp(event: PreSignUpTriggerEvent, deps: PreSignUpDeps): Promise<PreSignUpTriggerEvent> {
  const request = event.request;
  const input = { ...request.validationData, ...request.clientMetadata };
  const locale = normaliseLocale(request.userAttributes.locale) ?? normaliseLocale(input.locale);
  const fail = (code: SignUpRejection) => new SignUpRejected(code, locale);
  if (event.triggerSource === 'PreSignUp_AdminCreateUser') return event;
  if (event.triggerSource !== 'PreSignUp_SignUp') throw fail('sign_up_method_unavailable');

  const domain = String(request.userAttributes.email ?? '').split('@').pop() ?? '';
  if (isDisposableDomain(domain)) throw fail('email_disposable');
  // A link replaces the code when present; an empty field counts as absent. While the gate is closed, a sign-up with
  // neither (managed login's own page, say) is told about the invitation first.
  const link = input.activation_link !== undefined && input.activation_link !== '';
  if (!link && deps.gate !== 'open' && (input.invite_code === undefined || input.invite_code === '')) throw fail('invite_required');
  const now = deps.now();
  const consents = signUpConsents(input, now);
  if (!consents) throw fail('consent_required');
  if (link) {
    const link = await deps.resolveActivationLink(String(input.activation_link));
    if (!link) throw fail('activation_link_invalid');
    if (deps.gate === 'invite' && !link.issuerPlatformPilot) throw fail('activation_link_not_allowed');
  } else if (deps.gate !== 'open') {
    const code = normaliseInviteCode(input.invite_code);
    if (!code || !(await deps.consumeInviteCode(inviteCodeHash(code), now, event.userName))) throw fail('invite_invalid');
  }
  await deps.recordConsents(event.userName, consents);
  return event;
}

let deps: PreSignUpDeps | undefined;
export async function handler(event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> {
  deps ??= {
    gate: signUpGate(process.env.SIGNUP_GATE),
    consumeInviteCode: dynamoInviteCodes(process.env.TABLE_NAME!),
    recordConsents: dynamoConsents(process.env.TABLE_NAME!, new DynamoDBClient(INVITE_CODE_CLIENT_CONFIG)).record,
    resolveActivationLink: noActivationLinks,
    now: () => new Date(),
  };
  return preSignUp(event, deps);
}
