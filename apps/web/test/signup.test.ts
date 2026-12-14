import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import legal from '../../../legal/legal.json';
import { setConfig, type RuntimeConfig } from '../src/config';
import { confirmSignUp, failureKey, passwordEdgeSpaces, passwordLongEnough, REJECTIONS, resendCode, signUp, SignUpError, validEmail } from '../src/features/signup/cognito';
import { setLocale } from '../src/i18n';
import { useItalian } from './italian';

const config = (signUpEndpoint?: string): RuntimeConfig => ({ apiBaseUrl: '', apiV1BaseUrl: '/v1', auth: { mode: 'cognito', domain: 'https://login.example.invalid', clientId: 'synthetic-client', redirectUri: 'https://app.example.invalid/auth/callback', logoutUri: 'https://app.example.invalid/', ...(signUpEndpoint ? { signUpEndpoint } : {}) } });
const ENDPOINT = 'https://cognito-idp.eu-south-1.amazonaws.com/';

beforeAll(useItalian);
afterEach(() => { vi.unstubAllGlobals(); });

function pool(answer: () => Response) {
  const calls: { url: string; target: string | null; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, target: new Headers(init.headers).get('X-Amz-Target'), body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return answer();
  });
  return calls;
}
const failure = (type: string, message = '', status = 400) => new Response(JSON.stringify({ __type: type, message }), { status, headers: { 'Content-Type': 'application/x-amz-json-1.1' } });

describe('sign-up through the pool\'s API (PR-30)', () => {
  it('sends SignUp with the invite code, the page language and the legal versions the user accepted (PR-24)', async () => {
    setConfig(config(ENDPOINT));
    await setLocale('en', { persist: false });
    const calls = pool(() => new Response(JSON.stringify({ UserConfirmed: false, UserSub: 'synthetic-sub' })));
    await signUp({ email: 'persona@example.invalid', password: 'una frase lunga da ricordare', inviteCode: 'INVITO-SINTETICO' });
    await setLocale('it', { persist: false });
    expect(calls).toEqual([{ url: ENDPOINT, target: 'AWSCognitoIdentityProviderService.SignUp', body: {
      ClientId: 'synthetic-client', Username: 'persona@example.invalid', Password: 'una frase lunga da ricordare',
      UserAttributes: [{ Name: 'email', Value: 'persona@example.invalid' }, { Name: 'locale', Value: 'en' }],
      // The pre-sign-up trigger refuses a sign-up without all three versions, or with an onerous-clauses version other than the terms'.
      ClientMetadata: { invite_code: 'INVITO-SINTETICO', terms_version: legal.documents.terms.version, privacy_version: legal.documents.privacy.version, onerous_clauses_version: legal.documents.terms.version, locale: 'en' },
    } }]);
  });

  it('confirms the email code and asks for a new one with the client ID only, never a token', async () => {
    setConfig(config(ENDPOINT));
    const calls = pool(() => new Response('{}'));
    await confirmSignUp('persona@example.invalid', '123456');
    await resendCode('persona@example.invalid');
    expect(calls.map(call => [call.target, call.body])).toEqual([
      ['AWSCognitoIdentityProviderService.ConfirmSignUp', { ClientId: 'synthetic-client', Username: 'persona@example.invalid', ConfirmationCode: '123456' }],
      ['AWSCognitoIdentityProviderService.ResendConfirmationCode', { ClientId: 'synthetic-client', Username: 'persona@example.invalid' }],
    ]);
  });

  it('shows its own copy for every refusal of the pre-sign-up trigger, wrapped the way Cognito wraps it', async () => {
    setConfig(config(ENDPOINT));
    for (const code of REJECTIONS) {
      pool(() => failure('UserLambdaValidationException', `PreSignUp failed with error [${code}] Testo del trigger.`));
      const error = await signUp({ email: 'a@example.invalid', password: 'x'.repeat(12), inviteCode: 'X' }).then(() => undefined, (caught: unknown) => caught as SignUpError);
      expect(error).toBeInstanceOf(SignUpError);
      expect(error!.key).toBe(`signup.rejection.${code}`);
      expect(error!.message, 'the page\'s copy, never the pool\'s text').not.toContain('Testo del trigger');
    }
    expect(failureKey('SignUp', 'UserLambdaValidationException', 'PreSignUp failed with error [something_new] x.', 400)).toBe('signup.errors.generic');
  });

  it('maps the pool\'s exceptions and the edge ACL\'s block to the page\'s copy, by operation', () => {
    expect(failureKey('SignUp', 'UsernameExistsException', '', 400)).toBe('signup.errors.exists');
    expect(failureKey('SignUp', 'InvalidPasswordException', '', 400)).toBe('signup.errors.password');
    expect(failureKey('ConfirmSignUp', 'CodeMismatchException', '', 400)).toBe('signup.errors.codeMismatch');
    expect(failureKey('ConfirmSignUp', 'ExpiredCodeException', '', 400)).toBe('signup.errors.codeExpired');
    // Confirmed already: ConfirmSignUp says NotAuthorized, ResendConfirmationCode InvalidParameter; SignUp's NotAuthorized is not that.
    expect(failureKey('ConfirmSignUp', 'NotAuthorizedException', 'User cannot be confirmed. Current status is CONFIRMED', 400)).toBe('signup.errors.alreadyConfirmed');
    expect(failureKey('ConfirmSignUp', 'NotAuthorizedException', 'Operation not permitted', 400)).toBe('signup.errors.generic');
    expect(failureKey('ResendConfirmationCode', 'InvalidParameterException', 'User is already confirmed.', 400)).toBe('signup.errors.alreadyConfirmed');
    expect(failureKey('SignUp', 'NotAuthorizedException', 'SignUp is not permitted for this user pool', 400)).toBe('signup.errors.generic');
    expect(failureKey('SignUp', 'LimitExceededException', '', 400)).toBe('signup.errors.tooMany');
    expect(failureKey('SignUp', 'ForbiddenException', '', 403), 'the pool\'s edge ACL (cognito-per-ip, IP reputation)').toBe('signup.errors.blocked');
    expect(failureKey('SignUp', '', '', 429)).toBe('signup.errors.tooMany');
    expect(failureKey('SignUp', '', '', 503)).toBe('signup.errors.unavailable');
    expect(failureKey('SignUp', 'SomethingElse', '', 400)).toBe('signup.errors.generic');
  });

  it('reads `prefix#Exception` types, and turns no answer or no endpoint into its own errors', async () => {
    setConfig(config(ENDPOINT));
    pool(() => failure('com.amazonaws.cognito#CodeMismatchException'));
    await expect(confirmSignUp('a@example.invalid', '000000')).rejects.toMatchObject({ type: 'CodeMismatchException', key: 'signup.errors.codeMismatch' });
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(resendCode('a@example.invalid')).rejects.toMatchObject({ type: 'network', key: 'signup.errors.network' });
    setConfig(config());
    await expect(resendCode('a@example.invalid')).rejects.toMatchObject({ key: 'signup.errors.notConfigured' });
  });

  it('says the gateway\'s English-only problems in the page\'s words', async () => {
    const { errorMessage } = await import('../src/i18n');
    const problem = (code: string) => Object.assign(new Error('Request blocked by the edge firewall.'), { problem: { code } });
    expect(errorMessage(problem('request_blocked'))).toBe('La richiesta è stata bloccata dai nostri controlli di sicurezza. Riprova tra qualche minuto.');
    expect(errorMessage(problem('rate_limited'))).toBe('Troppe richieste in poco tempo. Aspetta qualche secondo e riprova.');
    expect(errorMessage(problem('service_unavailable'))).toBe('Non siamo riusciti a completare la richiesta. Riprova tra poco.');
    expect(errorMessage(problem('validation_failed')), 'the API\'s own problems are already in the page\'s language').toBe('Request blocked by the edge firewall.');
  });

  it('checks what the pool checks before sending: an email address, and 12 characters counted as the pool counts them', () => {
    expect(validEmail('persona@example.invalid')).toBe(true);
    for (const wrong of ['persona', 'persona@', 'persona@example', 'per sona@example.invalid', '']) expect(validEmail(wrong), wrong).toBe(false);
    expect(passwordLongEnough('abcdefghijkl')).toBe(true);
    expect(passwordLongEnough('abcdefghijk')).toBe(false);
    expect(passwordLongEnough('😀'.repeat(11)), 'eleven characters, 22 UTF-16 units').toBe(false);
    // The pool's pattern ^[\S]+.*[\S]+$ (Java's \S: ASCII whitespace only), so a no-break space at the edge is fine.
    for (const refused of [' una frase lunga', 'una frase lunga ', '\tuna frase lunga']) expect(passwordEdgeSpaces(refused), JSON.stringify(refused)).toBe(true);
    for (const accepted of ['una frase lunga', '\u00a0una frase lunga\u00a0']) expect(passwordEdgeSpaces(accepted), JSON.stringify(accepted)).toBe(false);
  });
});
