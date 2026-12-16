/**
 * The user-pool calls of the sign-up page (plan §2.1.1; PR-15 amended; PR-30): `SignUp`, `ConfirmSignUp` and
 * `ResendConfirmationCode`, sent by the browser to the pool's public API (`config.json` `auth.signUpEndpoint`) with the
 * web client's ID, a public client without a secret. Managed login cannot carry an invite code, so the page signs up
 * itself; it never signs in here. After the code, sign-in goes through managed login and the token handler (auth.ts),
 * so none of these calls returns a token.
 *
 * Every failure becomes a `SignUpError` naming a catalogue entry: the pool's English messages never reach the screen.
 * The pre-sign-up trigger's refusals (`UserLambdaValidationException`) carry their reason as `[code]` in the message
 * (apps/api/src/identity/messages.ts), so the page shows its own copy for each one.
 */
import { getConfig } from '@/config';
import { getLocale, LocalizedError, type MessageKey } from '@/i18n';
import { onerousClausesApproval, signUpConsentMetadata } from '@/features/legal/documents';

/** Why the pre-sign-up trigger refused a sign-up (apps/api/src/identity/messages.ts `SignUpRejection`). */
export const REJECTIONS = ['invite_required', 'invite_invalid', 'email_disposable', 'consent_required', 'activation_link_invalid', 'activation_link_not_allowed', 'sign_up_method_unavailable'] as const;
export type Rejection = (typeof REJECTIONS)[number];

/** A failed pool call: `type` is the pool's exception name (or `network`, `unavailable`), `key` the copy to show. */
export class SignUpError extends LocalizedError {
  constructor(readonly type: string, key: MessageKey) {
    super(key);
    this.name = 'SignUpError';
  }
}

type Operation = 'SignUp' | 'ConfirmSignUp' | 'ResendConfirmationCode';
const FAILURES: Record<string, MessageKey> = {
  UsernameExistsException: 'signup.errors.exists',
  InvalidPasswordException: 'signup.errors.password',
  InvalidParameterException: 'signup.errors.invalid',
  CodeMismatchException: 'signup.errors.codeMismatch',
  ExpiredCodeException: 'signup.errors.codeExpired',
  AliasExistsException: 'signup.errors.exists',
  UserNotFoundException: 'signup.errors.userNotFound',
  CodeDeliveryFailureException: 'signup.errors.delivery',
  TooManyRequestsException: 'signup.errors.tooMany',
  LimitExceededException: 'signup.errors.tooMany',
  TooManyFailedAttemptsException: 'signup.errors.tooMany',
};

/** The copy for a failed call, from the operation, the pool's exception name, its message and the HTTP status. */
export function failureKey(operation: Operation, type: string, message: string, status: number): MessageKey {
  if (type === 'UserLambdaValidationException') {
    const code = /\[([a-z_]+)\]/.exec(message)?.[1];
    return code && (REJECTIONS as readonly string[]).includes(code) ? `signup.rejection.${code as Rejection}` : 'signup.errors.generic';
  }
  // An account confirmed already (another tab, a second click): ConfirmSignUp refuses it, ResendConfirmationCode too.
  if ((operation === 'ConfirmSignUp' && type === 'NotAuthorizedException' && /current status is confirmed|already confirmed/i.test(message)) || (operation === 'ResendConfirmationCode' && type === 'InvalidParameterException' && /already confirmed/i.test(message))) return 'signup.errors.alreadyConfirmed';
  if (FAILURES[type]) return FAILURES[type];
  // The pool's edge ACL (per-IP limit, IP reputation) answers 403 ForbiddenException; 5xx is an outage.
  if (status === 403 || type === 'ForbiddenException') return 'signup.errors.blocked';
  if (status === 429) return 'signup.errors.tooMany';
  if (status >= 500) return 'signup.errors.unavailable';
  return 'signup.errors.generic';
}

async function call<T>(operation: Operation, body: Record<string, unknown>): Promise<T> {
  const { signUpEndpoint, clientId } = getConfig().auth;
  if (!signUpEndpoint) throw new SignUpError('unavailable', 'signup.errors.notConfigured');
  let response: Response;
  try {
    response = await fetch(signUpEndpoint, {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${operation}` },
      body: JSON.stringify({ ClientId: clientId, ...body }),
    });
  } catch { throw new SignUpError('network', 'signup.errors.network'); }
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.ok) return data as T;
  // `__type` is `ExceptionName` or `prefix#ExceptionName`.
  const type = String(data.__type ?? '').split('#').pop() ?? '';
  throw new SignUpError(type || `http_${response.status}`, failureKey(operation, type, String(data.message ?? data.Message ?? ''), response.status));
}

export interface SignUpInput { email: string; password: string; inviteCode: string }

/**
 * Creates the account, unconfirmed: the pool emails a 6-digit code in the page's language (`locale`). The metadata
 * carries the invite code and the legal versions the user accepted; the onerous-clauses approval is sent only because
 * its own control was checked (the caller checks both before calling).
 */
export function signUp({ email, password, inviteCode }: SignUpInput) {
  const locale = getLocale();
  return call<{ UserConfirmed?: boolean; UserSub?: string }>('SignUp', {
    Username: email, Password: password,
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'locale', Value: locale }],
    ClientMetadata: { invite_code: inviteCode, ...signUpConsentMetadata(), ...onerousClausesApproval(), locale },
  });
}

export const confirmSignUp = (email: string, code: string) => call<object>('ConfirmSignUp', { Username: email, ConfirmationCode: code });
export const resendCode = (email: string) => call<object>('ResendConfirmationCode', { Username: email });

/** What the page checks before sending: Cognito's own rules (12 characters, no composition rules; an email address). */
export const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
/** The pool refuses a password that starts or ends with whitespace (its pattern `^[\S]+.*[\S]+$`, ASCII whitespace only). */
export const passwordEdgeSpaces = (password: string) => /^[ \t\n\v\f\r]|[ \t\n\v\f\r]$/.test(password);
/** Characters as the pool counts them (code points), so an emoji counts once. */
export const passwordLongEnough = (password: string) => [...password].length >= 12;
