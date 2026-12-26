import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import type { CustomMessageTriggerEvent, PreSignUpTriggerEvent } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import { customMessage } from '../src/identity/custom-message.js';
import disposableDomains from '../src/identity/disposable-domains.json';
import { generateInviteCode, INVITE_CODE_ALPHABET, inviteCodeHash, normaliseInviteCode } from '../src/identity/invite-codes.js';
import { EMAILS, MESSAGE_LOCALES, normaliseLocale, rejectionCode, rejectionMessage, SIGN_UP_REJECTIONS } from '../src/identity/messages.js';
import { isDisposableDomain, noActivationLinks, preSignUp, signUpConsents, signUpGate, SignUpRejected, type PreSignUpDeps } from '../src/identity/pre-sign-up.js';
import type { ConsentRecord } from '../src/repo/consents.js';
import { consumeInviteCodeUpdate, dynamoInviteCodes, INVITE_CODE_CLIENT_CONFIG, inviteCodeItem } from '../src/repo/invite-codes.js';
import { keys } from '../src/repo/keys.js';
import { identityKeys } from '../src/repo/identity-keys.js';

// Synthetic addresses on reserved (example.*) and listed disposable domains only.
const NOW = new Date('2026-12-07T10:00:00Z');
const CODE = 'K7QF-3MZD-9WXA';
const USER = 'b3c1d2e4-0000-4000-8000-000000000001';

/** The legal versions a sign-up page sends with the user's acceptance (PR-24). */
const ACCEPTED = { terms_version: '2026-12-07', privacy_version: '2026-12-07', onerous_clauses_version: '2026-12-07' };

function signUp(overrides: { source?: string; email?: string; locale?: string; clientMetadata?: Record<string, string>; validationData?: Record<string, string>; consent?: Record<string, string> } = {}): PreSignUpTriggerEvent {
  return {
    version: '1', region: 'eu-south-1', userPoolId: 'eu-south-1_Example', userName: 'b3c1d2e4-0000-4000-8000-000000000001',
    callerContext: { awsSdkVersion: 'aws-sdk-js-3', clientId: 'exampleclient0000000000001' },
    triggerSource: (overrides.source ?? 'PreSignUp_SignUp') as PreSignUpTriggerEvent['triggerSource'],
    request: {
      userAttributes: { email: overrides.email ?? 'Test.User@Example.com', ...(overrides.locale ? { locale: overrides.locale } : {}) },
      validationData: { ...(overrides.consent ?? ACCEPTED), ...overrides.validationData },
      ...(overrides.clientMetadata ? { clientMetadata: overrides.clientMetadata } : {}),
    },
    response: { autoConfirmUser: false, autoVerifyEmail: false, autoVerifyPhone: false },
  } as PreSignUpTriggerEvent;
}
function deps(overrides: Partial<PreSignUpDeps> = {}) {
  const consumed: string[] = [];
  const recorded: Array<{ subject: string; records: readonly ConsentRecord[] }> = [];
  const value: PreSignUpDeps = {
    gate: 'invite', now: () => NOW, resolveActivationLink: noActivationLinks,
    consumeInviteCode: vi.fn(async (hash: string) => { consumed.push(hash); return hash === inviteCodeHash(normaliseInviteCode(CODE)!); }),
    recordConsents: vi.fn(async (subject: string, records: readonly ConsentRecord[]) => { recorded.push({ subject, records }); }),
    ...overrides,
  };
  return { deps: value, consumed, recorded };
}
async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(SignUpRejected);
  return error as SignUpRejected;
}

describe('invite codes', () => {
  it('are 12 Crockford base32 characters in three groups, from 60 random bits', () => {
    expect(generateInviteCode(size => Buffer.alloc(size, 0xff))).toBe('ZZZZ-ZZZZ-ZZZZ');
    expect(generateInviteCode(size => Buffer.from([...Array(size).keys()]))).toBe('0123-4567-89AB');
    const code = generateInviteCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(new Set(INVITE_CODE_ALPHABET).size).toBe(32);
  });
  it('normalise case, spaces, hyphens and the O/I/L look-alikes, and refuse anything else', () => {
    for (const typed of ['k7qf-3mzd-9wxa', ' K7QF 3MZD 9WXA ', 'K7QF3MZD9WXA']) expect(normaliseInviteCode(typed)).toBe('K7QF3MZD9WXA');
    expect(normaliseInviteCode('ABCD-OOII-LLUX')).toBeUndefined();
    expect(normaliseInviteCode('ABCD-OOII-LL11')).toBe('ABCD00111111');
    for (const bad of [undefined, 42, '', 'K7QF-3MZD', 'K7QF-3MZD-9WXA-1', 'K7QF-3MZD-9WX!', 'x'.repeat(65)]) expect(normaliseInviteCode(bad)).toBeUndefined();
  });
  it('are stored only as the sha256 of the normal form, under INVCODE#<sha256> / CODE, with uses, expiry and TTL', () => {
    const hash = inviteCodeHash('K7QF3MZD9WXA');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.inviteCode(hash)).toEqual({ pk: `INVCODE#${hash}`, sk: 'CODE' });
    const item = inviteCodeItem({ code: 'k7qf-3mzd-9wxa', uses: 2, expiresAt: new Date('2027-01-06T10:00:00Z'), now: NOW, label: 'pilot-wave-1' });
    expect(item).toEqual({ pk: `INVCODE#${hash}`, sk: 'CODE', object: 'invite_code', uses_left: 2, expires_at: 1_799_229_600, ttl: 1_799_229_600 + 30 * 86_400, created_at: '2026-12-07T10:00:00.000Z', label: 'pilot-wave-1' });
    expect(JSON.stringify(item)).not.toContain('K7QF');
    expect(() => inviteCodeItem({ code: 'nope', uses: 1, expiresAt: NOW, now: NOW })).toThrow(/not an invite code/);
    for (const uses of [0, 101, 1.5]) expect(() => inviteCodeItem({ code: CODE, uses, expiresAt: new Date('2027-01-01'), now: NOW })).toThrow(/uses/);
    expect(() => inviteCodeItem({ code: CODE, uses: 1, expiresAt: NOW, now: NOW })).toThrow(/future/);
    for (const label of ['Mario Rossi', 'mario@example.com', '', 'x'.repeat(41)]) expect(() => inviteCodeItem({ code: CODE, uses: 1, expiresAt: new Date('2027-01-01'), now: NOW, label })).toThrow(/label/);
  });
  it('lose one use by a conditional decrement that refuses unknown, used-up and expired codes, once per sign-up', () => {
    expect(consumeInviteCodeUpdate('ab'.repeat(32), NOW, USER)).toEqual({
      Key: { pk: { S: `INVCODE#${'ab'.repeat(32)}` }, sk: { S: 'CODE' } },
      UpdateExpression: 'SET uses_left = uses_left - :one, last_used_at = :used ADD consumers :consumers',
      ConditionExpression: 'uses_left >= :one AND expires_at > :now AND NOT contains(consumers, :consumer)',
      ExpressionAttributeValues: { ':one': { N: '1' }, ':now': { N: '1796637600' }, ':used': { S: '2026-12-07T10:00:00.000Z' }, ':consumers': { SS: [USER] }, ':consumer': { S: USER } },
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
  });
  it('map a failed condition to false, a retry of the same sign-up to true, and let every other DynamoDB error through', async () => {
    const failed = (item?: Record<string, unknown>) => new ConditionalCheckFailedException({ message: 'failed', $metadata: {}, ...(item ? { Item: item as never } : {}) });
    const send = vi.fn().mockResolvedValueOnce({})
      .mockRejectedValueOnce(failed())
      .mockRejectedValueOnce(failed({ uses_left: { N: '0' }, consumers: { SS: ['another-user'] } }))
      .mockRejectedValueOnce(failed({ uses_left: { N: '0' }, consumers: { SS: ['another-user', USER] } }))
      .mockRejectedValueOnce(Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' }));
    const consume = dynamoInviteCodes('Ledger', { send } as never);
    await expect(consume('ab'.repeat(32), NOW, USER)).resolves.toBe(true);
    expect(send.mock.calls[0]![0].input).toMatchObject({ TableName: 'Ledger', ConditionExpression: 'uses_left >= :one AND expires_at > :now AND NOT contains(consumers, :consumer)' });
    await expect(consume('ab'.repeat(32), NOW, USER), 'unknown code').resolves.toBe(false);
    await expect(consume('ab'.repeat(32), NOW, USER), 'used up by someone else').resolves.toBe(false);
    await expect(consume('ab'.repeat(32), NOW, USER), 'this sign-up already took its use').resolves.toBe(true);
    await expect(consume('ab'.repeat(32), NOW, USER)).rejects.toThrow('throttled');
    // A stalled request fails and is retried once, inside Cognito's 5 s: (1 s connect + 1.5 s answer) × 2.
    expect(INVITE_CODE_CLIENT_CONFIG).toEqual({ maxAttempts: 2, requestHandler: { connectionTimeout: 1000, requestTimeout: 1500, throwOnRequestTimeout: true } });
  });
});

describe('pre-sign-up trigger', () => {
  it('uses the same invitation and consent keys without bundling application storage or billing code', async () => {
    expect(Object.keys(identityKeys).sort()).toEqual(['consent', 'inviteCode']);
    expect(keys.inviteCode).toBe(identityKeys.inviteCode);
    expect(keys.consent).toBe(identityKeys.consent);
    const result = await build({
      entryPoints: [fileURLToPath(new URL('../src/identity/pre-sign-up.ts', import.meta.url))],
      platform: 'node', target: 'node24', format: 'cjs', bundle: true, minify: true, write: false, metafile: true,
    });
    const inputs = Object.keys(result.metafile.inputs).map(name => name.replaceAll('\\', '/'));
    const repoFiles = inputs.filter(name => name.includes('src/repo/')).map(name => name.split('src/repo/').at(-1)).sort();
    expect(repoFiles).toEqual(['consents.ts', 'identity-keys.ts', 'invite-codes.ts', 'key-components.ts']);
    expect(inputs.some(name => name.includes('/src/v1/'))).toBe(false);
  });

  it('refuses a sign-up without a code, in the user locale or in both languages', async () => {
    const { deps: d } = deps();
    expect((await rejection(preSignUp(signUp({ locale: 'it-IT' }), d))).message).toBe(`[invite_required] ${SIGN_UP_REJECTIONS.invite_required.it}`);
    expect((await rejection(preSignUp(signUp({ locale: 'en_GB' }), d))).message).toBe(`[invite_required] ${SIGN_UP_REJECTIONS.invite_required.en}`);
    expect((await rejection(preSignUp(signUp({ clientMetadata: { locale: 'en', invite_code: '' } }), d))).code).toBe('invite_required');
    expect((await rejection(preSignUp(signUp(), d))).message).toBe(`[invite_required] ${SIGN_UP_REJECTIONS.invite_required.it} / ${SIGN_UP_REJECTIONS.invite_required.en}`);
    expect(d.consumeInviteCode).not.toHaveBeenCalled();
  });
  it('accepts a valid code from ClientMetadata or ValidationData and consumes one use of its hash', async () => {
    const { deps: d, consumed } = deps();
    const event = signUp({ clientMetadata: { invite_code: 'k7qf 3mzd 9wxa' } });
    await expect(preSignUp(event, d)).resolves.toBe(event);
    expect(event.response).toEqual({ autoConfirmUser: false, autoVerifyEmail: false, autoVerifyPhone: false });
    await preSignUp(signUp({ validationData: { invite_code: CODE } }), d);
    expect(consumed).toEqual([inviteCodeHash('K7QF3MZD9WXA'), inviteCodeHash('K7QF3MZD9WXA')]);
    expect(d.consumeInviteCode).toHaveBeenCalledWith(inviteCodeHash('K7QF3MZD9WXA'), NOW, USER);
  });
  it('refuses an unknown, used-up or expired code, and a malformed one without a lookup', async () => {
    const { deps: d } = deps();
    expect((await rejection(preSignUp(signUp({ locale: 'en', clientMetadata: { invite_code: 'AAAA-BBBB-CCCC' } }), d))).message).toBe(`[invite_invalid] ${SIGN_UP_REJECTIONS.invite_invalid.en}`);
    expect(d.consumeInviteCode).toHaveBeenCalledTimes(1);
    expect((await rejection(preSignUp(signUp({ clientMetadata: { invite_code: 'not-a-code' } }), d))).code).toBe('invite_invalid');
    expect(d.consumeInviteCode).toHaveBeenCalledTimes(1);
  });
  it('refuses disposable domains, subdomains included, before any code is consumed', async () => {
    const { deps: d } = deps();
    for (const email of ['someone@mailinator.com', 'someone@Sub.Mailinator.COM', 'someone@yopmail.com']) {
      expect((await rejection(preSignUp(signUp({ email, clientMetadata: { invite_code: CODE } }), d))).code).toBe('email_disposable');
    }
    expect(d.consumeInviteCode).not.toHaveBeenCalled();
    expect(isDisposableDomain('example.com')).toBe(false);
    expect(isDisposableDomain('com')).toBe(false);
    expect(isDisposableDomain('mailinator.com.')).toBe(true);
    expect(disposableDomains.length).toBeGreaterThan(10_000);
    for (const common of ['gmail.com', 'libero.it', 'virgilio.it', 'tiscali.it', 'outlook.it', 'icloud.com', 'pec.it', 'legalmail.it']) expect(isDisposableDomain(common), common).toBe(false);
  });
  it('lets administrator-created users through and refuses federated sign-ups', async () => {
    const { deps: d } = deps();
    await expect(preSignUp(signUp({ source: 'PreSignUp_AdminCreateUser' }), d)).resolves.toBeDefined();
    expect((await rejection(preSignUp(signUp({ source: 'PreSignUp_ExternalProvider', clientMetadata: { invite_code: CODE } }), d))).code).toBe('sign_up_method_unavailable');
    expect(d.consumeInviteCode).not.toHaveBeenCalled();
  });
  it('with the gate open, needs no code', async () => {
    const { deps: d } = deps({ gate: 'open' });
    await expect(preSignUp(signUp(), d)).resolves.toBeDefined();
    expect(d.consumeInviteCode).not.toHaveBeenCalled();
    expect(signUpGate('invite')).toBe('invite');
    for (const value of [undefined, '', 'closed', 'OPEN']) expect(() => signUpGate(value)).toThrow(/SIGNUP_GATE/);
  });
  it('accepts an activation link instead of a code only from a platform_pilot issuer while the gate is closed', async () => {
    const links: Record<string, { issuerPlatformPilot: boolean }> = { pilot: { issuerPlatformPilot: true }, other: { issuerPlatformPilot: false } };
    const resolveActivationLink = async (token: string) => links[token];
    const { deps: closed } = deps({ resolveActivationLink });
    await expect(preSignUp(signUp({ clientMetadata: { activation_link: 'pilot' } }), closed)).resolves.toBeDefined();
    expect((await rejection(preSignUp(signUp({ locale: 'it', clientMetadata: { activation_link: 'other', invite_code: CODE } }), closed))).message).toBe(`[activation_link_not_allowed] ${SIGN_UP_REJECTIONS.activation_link_not_allowed.it}`);
    expect((await rejection(preSignUp(signUp({ clientMetadata: { activation_link: 'forged' } }), closed))).code).toBe('activation_link_invalid');
    expect(closed.consumeInviteCode).not.toHaveBeenCalled();
    // An empty link field counts as absent: the code decides.
    await expect(preSignUp(signUp({ clientMetadata: { activation_link: '', invite_code: CODE } }), closed)).resolves.toBeDefined();
    expect(closed.consumeInviteCode).toHaveBeenCalledTimes(1);
    const { deps: open } = deps({ gate: 'open', resolveActivationLink });
    await expect(preSignUp(signUp({ clientMetadata: { activation_link: 'other' } }), open)).resolves.toBeDefined();
    // No link is issued before PR-50: the production resolver refuses every token.
    const { deps: production } = deps();
    expect((await rejection(preSignUp(signUp({ clientMetadata: { activation_link: 'pilot' } }), production))).code).toBe('activation_link_invalid');
  });
});

describe('pre-sign-up trigger: acceptance of the legal texts (PR-24)', () => {
  const declared = (version: string, accepted_at = NOW.toISOString()): ConsentRecord[] => [
    { document: 'terms', version, accepted_at, source: 'sign_up' }, { document: 'privacy', version, accepted_at, source: 'sign_up' },
    { document: 'onerous_clauses', version, accepted_at, source: 'sign_up' },
  ];
  it('refuses a sign-up without the three versions, with a malformed one or with one dated after today, before any code is used', async () => {
    const { deps: d } = deps();
    const { onerous_clauses_version: _, ...withoutClauses } = ACCEPTED;
    // NOW is 7 December in Rome: a version of 8 December is not published yet, so nobody can have read it.
    for (const consent of <Array<Record<string, string>>>[{}, { terms_version: '2026-12-07' }, { privacy_version: '2026-12-07' }, withoutClauses, { ...ACCEPTED, terms_version: '07/12/2026' }, { ...ACCEPTED, privacy_version: '2026-13-01' }, { ...ACCEPTED, terms_version: '' }, { ...ACCEPTED, onerous_clauses_version: '2026-12-08' }, { ...ACCEPTED, privacy_version: '2027-03-01' }, { ...ACCEPTED, onerous_clauses_version: '2026-11-30' }]) {
      const error = await rejection(preSignUp(signUp({ locale: 'it', consent, clientMetadata: { invite_code: CODE } }), d));
      expect(error.message, JSON.stringify(consent)).toBe(`[consent_required] ${SIGN_UP_REJECTIONS.consent_required.it}`);
    }
    expect(d.consumeInviteCode).not.toHaveBeenCalled();
    expect(d.recordConsents).not.toHaveBeenCalled();
    expect(signUpConsents({ ...ACCEPTED, terms_version: ['2026-12-07'] }, NOW), 'only strings').toBeUndefined();
    // 23:30 UTC on 7 December is 00:30 on 8 December in Rome: a text published on the 8th can be accepted.
    expect(signUpConsents({ ...ACCEPTED, terms_version: '2026-12-08', onerous_clauses_version: '2026-12-08' }, new Date('2026-12-07T23:30:00Z'))).toHaveLength(3);
  });
  it('tells a sign-up with neither an invite code nor a link about the invitation first, as managed login cannot send either', async () => {
    const { deps: d } = deps();
    expect((await rejection(preSignUp(signUp({ locale: 'en', consent: {} }), d))).message).toBe(`[invite_required] ${SIGN_UP_REJECTIONS.invite_required.en}`);
  });
  it('records both versions under the Cognito user name (the sub) once the code is used, from ClientMetadata or ValidationData', async () => {
    const { deps: d, recorded } = deps();
    const order: string[] = [];
    vi.mocked(d.consumeInviteCode).mockImplementation(async () => { order.push('consume'); return true; });
    vi.mocked(d.recordConsents).mockImplementation(async (subject, records) => { order.push('record'); recorded.push({ subject, records }); });
    await preSignUp(signUp({ consent: {}, clientMetadata: { invite_code: CODE, terms_version: '2026-12-07', privacy_version: '2026-11-30', onerous_clauses_version: '2026-12-07' } }), d);
    expect(order).toEqual(['consume', 'record']);
    expect(recorded).toEqual([{ subject: USER, records: [
      { document: 'terms', version: '2026-12-07', accepted_at: '2026-12-07T10:00:00.000Z', source: 'sign_up' },
      { document: 'privacy', version: '2026-11-30', accepted_at: '2026-12-07T10:00:00.000Z', source: 'sign_up' },
      { document: 'onerous_clauses', version: '2026-12-07', accepted_at: '2026-12-07T10:00:00.000Z', source: 'sign_up' },
    ] }]);
    expect(JSON.stringify(recorded), 'no address, no IP: Cognito gives the trigger none').not.toMatch(/@|ip_hash/);
  });
  it('records them with the gate open and for activation links too, but never for a refused sign-up or an administrator', async () => {
    const { deps: open, recorded: openRecorded } = deps({ gate: 'open' });
    await preSignUp(signUp({ consent: { terms_version: '2026-12-01', privacy_version: '2026-12-01', onerous_clauses_version: '2026-12-01' } }), open);
    expect(openRecorded).toEqual([{ subject: USER, records: declared('2026-12-01') }]);
    const { deps: link, recorded: linkRecorded } = deps({ resolveActivationLink: async () => ({ issuerPlatformPilot: true }) });
    await preSignUp(signUp({ clientMetadata: { activation_link: 'pilot' } }), link);
    expect(linkRecorded).toEqual([{ subject: USER, records: declared('2026-12-07') }]);
    const { deps: closed } = deps();
    for (const event of [signUp(), signUp({ clientMetadata: { invite_code: 'AAAA-BBBB-CCCC' } }), signUp({ email: 'x@mailinator.com', clientMetadata: { invite_code: CODE } })]) await rejection(preSignUp(event, closed));
    await preSignUp(signUp({ source: 'PreSignUp_AdminCreateUser', consent: {} }), closed);
    expect(closed.recordConsents).not.toHaveBeenCalled();
  });
  it('fails the sign-up when the record cannot be written, so no account exists without its acceptance', async () => {
    const { deps: d } = deps({ recordConsents: async () => { throw new Error('throttled'); } });
    await expect(preSignUp(signUp({ clientMetadata: { invite_code: CODE } }), d)).rejects.toThrow('throttled');
  });
});

describe('locales and copy', () => {
  it('find the rejection code in the message Cognito wraps', () => {
    const wrapped = `PreSignUp failed with error ${rejectionMessage('invite_required', 'en')}.`;
    expect(rejectionCode(wrapped)).toBe('invite_required');
    expect(rejectionCode(`PreSignUp failed with error ${rejectionMessage('email_disposable', undefined)}.`)).toBe('email_disposable');
    for (const other of ['User already exists', 'PreSignUp failed with error [not_a_code] x.', '']) expect(rejectionCode(other)).toBeUndefined();
  });
  it('normalise it/en tags and ignore other or malformed values', () => {
    for (const [value, expected] of [['it', 'it'], ['it-IT', 'it'], ['IT_it', 'it'], ['en', 'en'], ['en-GB', 'en'], [' en_US ', 'en'], ['de-DE', undefined], ['italian', undefined], ['', undefined], ['e', undefined], [`it-${'x'.repeat(40)}`, undefined], [42, undefined]] as const) {
      expect(normaliseLocale(value), String(value)).toBe(expected);
    }
  });
  it('have every message and email in both languages', () => {
    for (const texts of Object.values(SIGN_UP_REJECTIONS)) for (const locale of MESSAGE_LOCALES) {
      expect(texts[locale].length).toBeGreaterThan(10);
      expect(texts[locale], 'Cognito adds the final full stop').not.toMatch(/\.$/);
    }
    for (const templates of Object.values(EMAILS)) {
      for (const locale of MESSAGE_LOCALES) {
        expect(templates[locale].subject.length).toBeLessThanOrEqual(140);
        expect(templates[locale].lines.filter(line => line === '{code}'), 'the code stands alone').toHaveLength(1);
      }
    }
  });
});

function message(source: CustomMessageTriggerEvent['triggerSource'], attributes: Record<string, string> = {}, clientMetadata?: Record<string, string>): CustomMessageTriggerEvent {
  return {
    version: '1', region: 'eu-south-1', userPoolId: 'eu-south-1_Example', userName: 'b3c1d2e4-0000-4000-8000-000000000001',
    callerContext: { awsSdkVersion: 'aws-sdk-js-3', clientId: 'exampleclient0000000000001' }, triggerSource: source,
    request: { userAttributes: { email: 'test.user@example.com', ...attributes }, codeParameter: '{####}', linkParameter: '{##Click Here##}', usernameParameter: source === 'CustomMessage_AdminCreateUser' ? '{username}' : null, ...(clientMetadata ? { clientMetadata } : {}) },
    response: { smsMessage: null, emailMessage: null, emailSubject: null },
  } as CustomMessageTriggerEvent;
}

describe('custom-message trigger', () => {
  it('writes the verification email in Italian when locale=it and by default, in English when locale=en', () => {
    const it = customMessage(message('CustomMessage_SignUp', { locale: 'it' }));
    expect(it.response.emailSubject).toBe(EMAILS.sign_up.it.subject);
    expect(it.response.emailMessage).toContain('<html lang="it"><head><meta charset="utf-8"><title>OpenFatture: il tuo codice di verifica</title></head>');
    expect(it.response.emailMessage).toContain('<p>Il tuo codice per confermare l\'indirizzo email è:</p><p><strong>{####}</strong></p>');
    expect(customMessage(message('CustomMessage_SignUp')).response.emailSubject).toBe(EMAILS.sign_up.it.subject);
    expect(customMessage(message('CustomMessage_SignUp', { locale: 'de' })).response.emailSubject).toBe(EMAILS.sign_up.it.subject);
    const en = customMessage(message('CustomMessage_SignUp', { locale: 'en-GB' }));
    expect(en.response.emailSubject).toBe('OpenFatture: your verification code');
    expect(en.response.emailMessage).toContain('<p>Your code to confirm your email address is:</p><p><strong>{####}</strong></p>');
    expect(customMessage(message('CustomMessage_SignUp', {}, { locale: 'en' })).response.emailSubject).toBe(EMAILS.sign_up.en.subject);
  });
  it('covers every email Cognito sends with its placeholders', () => {
    const kinds = { CustomMessage_SignUp: 'sign_up', CustomMessage_ResendCode: 'sign_up', CustomMessage_ForgotPassword: 'forgot_password', CustomMessage_UpdateUserAttribute: 'new_email', CustomMessage_VerifyUserAttribute: 'confirm_email', CustomMessage_Authentication: 'sign_in_code', CustomMessage_AdminCreateUser: 'admin_invitation' } as const;
    for (const [source, kind] of Object.entries(kinds)) for (const locale of MESSAGE_LOCALES) {
      const event = customMessage(message(source as CustomMessageTriggerEvent['triggerSource'], { locale }));
      expect(event.response.emailSubject, source).toBe(EMAILS[kind][locale].subject);
      expect(event.response.emailMessage, source).toContain('<p><strong>{####}</strong></p>');
      // Cognito refuses an administrator invitation without both placeholders.
      if (source === 'CustomMessage_AdminCreateUser') expect(event.response.emailMessage, locale).toMatch(/\{username\}.*\{####\}/);
      expect(event.response.smsMessage).toBeNull();
    }
  });
  it('leaves an unknown trigger source untouched', () => {
    const event = message('CustomMessage_Unknown' as CustomMessageTriggerEvent['triggerSource']);
    expect(customMessage(event).response).toEqual({ smsMessage: null, emailMessage: null, emailSubject: null });
  });
});
