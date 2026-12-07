import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { buildApp, type AppOptions } from '../src/app.js';
import { consentIpHasher, hmacIp } from '../src/consent-ip.js';
import { consentKey, consentPut, dynamoConsents, MemoryConsents } from '../src/repo/consents.js';
import { MemoryStore } from '../src/store.js';
import { generateApiKey } from '../src/v1/api-key-format.js';
import { consentStatus, consentStatusSchema, CURRENT_LEGAL_VERSIONS } from '../src/v1/consents.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { problemSchema } from '../src/v1/errors/problem.js';
import legal from '../../../legal/legal.json';

// Synthetic subjects and documentation-range IP addresses (RFC 5737) only.
const SUBJECT = '3f6c2a9e-0b1d-4c55-9a7e-2d8f1e4b6c0a';
const NOW = new Date('2026-12-07T10:15:00Z');
const KEY = Buffer.from('k'.repeat(64));
const CURRENT = { terms_version: legal.documents.terms.version, privacy_version: legal.documents.privacy.version, onerous_clauses_version: legal.documents.terms.version };
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const verifySession = async (token: string) => { if (token !== 'valid.session.token') throw new Error('invalid'); return { subject: SUBJECT }; };
function v1(options: Partial<AppOptions> = {}) {
  const consents = new MemoryConsents();
  const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo' }, verifySession, consents, ipHash: async ip => hmacIp(KEY, ip), now: () => NOW, ...options });
  apps.push(app);
  return { app, consents };
}
const session = { authorization: 'Bearer valid.session.token' };
const post = (app: FastifyInstance, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/v1/me/consents', headers: { ...session, ...headers }, payload: payload as object, remoteAddress: '192.0.2.10' });

describe('/v1/me/consents', () => {
  it('a new user (or one who signed up before a text changed) must accept the current versions', async () => {
    const { app, consents } = v1();
    const fresh = await app.inject({ url: '/v1/me/consents', headers: session });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json()).toEqual({ object: 'consent_status', action_required: true, documents: [
      { document: 'terms', current_version: CURRENT.terms_version, accepted_version: null, accepted_at: null, up_to_date: false },
      { document: 'privacy', current_version: CURRENT.privacy_version, accepted_version: null, accepted_at: null, up_to_date: false },
      { document: 'onerous_clauses', current_version: CURRENT.terms_version, accepted_version: null, accepted_at: null, up_to_date: false },
    ] });
    // Recorded at sign-up (the trigger) for an older privacy notice: terms are up to date, the notice is not.
    await consents.record(SUBJECT, [
      { document: 'terms', version: CURRENT.terms_version, accepted_at: '2026-12-07T09:00:00.000Z', source: 'sign_up' },
      { document: 'privacy', version: '2026-01-01', accepted_at: '2026-12-07T09:00:00.000Z', source: 'sign_up' },
      { document: 'onerous_clauses', version: CURRENT.terms_version, accepted_at: '2026-12-07T09:00:00.000Z', source: 'sign_up' },
    ]);
    const status = (await app.inject({ url: '/v1/me/consents', headers: session })).json();
    expect(status.action_required).toBe(true);
    expect(status.documents).toEqual([
      { document: 'terms', current_version: CURRENT.terms_version, accepted_version: CURRENT.terms_version, accepted_at: '2026-12-07T09:00:00.000Z', up_to_date: true },
      { document: 'privacy', current_version: CURRENT.privacy_version, accepted_version: '2026-01-01', accepted_at: '2026-12-07T09:00:00.000Z', up_to_date: false },
      { document: 'onerous_clauses', current_version: CURRENT.terms_version, accepted_version: CURRENT.terms_version, accepted_at: '2026-12-07T09:00:00.000Z', up_to_date: true },
    ]);
  });

  it('records the current versions with the time, the source and a keyed hash of the client IP, never the address', async () => {
    const { app, consents } = v1();
    const response = await post(app, CURRENT);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ object: 'consent_status', action_required: false });
    const stored = await consents.list(SUBJECT);
    expect(stored).toEqual([
      { document: 'onerous_clauses', version: CURRENT.terms_version, accepted_at: NOW.toISOString(), source: 'api', ip_hash: hmacIp(KEY, '192.0.2.10') },
      { document: 'privacy', version: CURRENT.privacy_version, accepted_at: NOW.toISOString(), source: 'api', ip_hash: hmacIp(KEY, '192.0.2.10') },
      { document: 'terms', version: CURRENT.terms_version, accepted_at: NOW.toISOString(), source: 'api', ip_hash: hmacIp(KEY, '192.0.2.10') },
    ]);
    expect(JSON.stringify([...consents.items])).not.toContain('192.0.2.10');
    expect([...consents.items.keys()]).toEqual([`CONSENT#${SUBJECT}|terms#${CURRENT.terms_version}`, `CONSENT#${SUBJECT}|privacy#${CURRENT.privacy_version}`, `CONSENT#${SUBJECT}|onerous_clauses#${CURRENT.terms_version}`]);
  });

  it('is idempotent: a repeated acceptance keeps the first record', async () => {
    const { app, consents } = v1();
    await post(app, { terms_version: CURRENT.terms_version });
    const later = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo' }, verifySession, consents, ipHash: async () => 'other', now: () => new Date('2027-01-01T00:00:00Z') });
    apps.push(later);
    expect((await post(later, CURRENT)).statusCode).toBe(200);
    const terms = (await consents.list(SUBJECT)).find(record => record.document === 'terms');
    expect(terms).toMatchObject({ accepted_at: NOW.toISOString(), ip_hash: hmacIp(KEY, '192.0.2.10') });
  });

  it('refuses a version that is not in force with 409 legal_version_outdated, naming the current one, and records nothing', async () => {
    const { app, consents } = v1();
    const response = await post(app, { terms_version: '2020-01-01', privacy_version: CURRENT.privacy_version }, { 'accept-language': 'it' });
    const body = response.json();
    expect(response.statusCode).toBe(409);
    expect(problemSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ code: 'legal_version_outdated', title: PROBLEM_CATALOG.legal_version_outdated.title.it, retryable: false });
    expect(body.errors).toEqual([{ pointer: '/terms_version', code: 'not_current', detail: `Questa non è la versione in vigore. Mostra all’utente il testo attuale (${CURRENT.terms_version}) e invia la sua versione.` }]);
    expect(consents.items.size).toBe(0);
  });

  it('validates the body: at least one version, YYYY-MM-DD dates, no other field', async () => {
    const { app } = v1();
    for (const payload of [{}, { terms_version: '7/12/2026' }, { ...CURRENT, dpa_version: CURRENT.terms_version }, { terms_version: 20261207 }]) {
      const response = await post(app, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(422);
      expect(response.json().code).toBe('validation_failed');
    }
    // An empty body names what is missing, in the request's language, never a raw validator code.
    for (const [locale, detail] of [['en', 'Send at least one of `terms_version`, `privacy_version` and `onerous_clauses_version`.'], ['it', 'Invia almeno uno tra `terms_version`, `privacy_version` e `onerous_clauses_version`.']]) {
      expect((await post(app, {}, { 'accept-language': locale! })).json().errors).toEqual([{ pointer: '', code: 'at_least_one_version', detail }]);
    }
  });

  it('is for signed-in people only: 401 without a token, 403 permission_denied for an API key', async () => {
    const { app } = v1({ resolveApiKey: async () => ({ type: 'api_key', mode: 'test', keyId: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', scopes: null, agent: false }) });
    expect((await app.inject({ url: '/v1/me/consents' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/me/consents', payload: CURRENT })).statusCode).toBe(401);
    const key = { authorization: `Bearer ${generateApiKey('test')}` };
    for (const response of [await app.inject({ url: '/v1/me/consents', headers: key }), await app.inject({ method: 'POST', url: '/v1/me/consents', headers: key, payload: CURRENT })]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('permission_denied');
    }
  });

  it('serves the versions of legal/legal.json; the onerous clauses follow the terms version', () => {
    expect(CURRENT_LEGAL_VERSIONS).toEqual({ terms: CURRENT.terms_version, privacy: CURRENT.privacy_version, onerous_clauses: CURRENT.terms_version });
  });

  it('counts a record whose time it cannot serve, with no time, and serves a readable one as an ISO instant', () => {
    const current = { terms: '2026-12-07', privacy: '2026-12-07', onerous_clauses: '2026-12-07' };
    for (const unreadable of ['not a date', '', '0', '+010000-01-01T00:00:00Z', '9999-12-31T23:00:00-05:00']) {
      const status = consentStatus([
        { document: 'terms', version: '2026-12-07', accepted_at: unreadable, source: 'api' },
        { document: 'privacy', version: '2026-12-07', accepted_at: '2026-12-07T11:15:00+01:00', source: 'sign_up' },
        { document: 'onerous_clauses', version: '2026-12-07', accepted_at: '2026-12-07T10:15:00Z', source: 'sign_up' },
      ], current);
      // The record cannot be written again, so dropping it would ask the user forever; and the response stays valid.
      expect(consentStatusSchema.parse(status).action_required, unreadable).toBe(false);
      expect(status.documents.map(document => [document.document, document.accepted_version, document.accepted_at])).toEqual([['terms', '2026-12-07', null], ['privacy', '2026-12-07', '2026-12-07T10:15:00.000Z'], ['onerous_clauses', '2026-12-07', '2026-12-07T10:15:00.000Z']]);
    }
  });

  it('reads the version in force when it is recorded, else the latest one, per document', () => {
    const status = consentStatus([
      { document: 'terms', version: '2026-12-07', accepted_at: '2026-12-07T09:00:00.000Z', source: 'sign_up' },
      { document: 'terms', version: '2027-03-01', accepted_at: '2027-03-02T09:00:00.000Z', source: 'api' },
      { document: 'privacy', version: '2026-12-07', accepted_at: '2026-12-07T09:00:00.000Z', source: 'sign_up' },
    ], { terms: '2026-12-07', privacy: '2027-03-01', onerous_clauses: '2026-12-07' });
    expect(status.documents.map(document => [document.document, document.accepted_version, document.up_to_date])).toEqual([['terms', '2026-12-07', true], ['privacy', '2026-12-07', false], ['onerous_clauses', null, false]]);
    expect(status.action_required).toBe(true);
  });
});

describe('acceptance records in the Ledger', () => {
  it('live under CONSENT#<sub> / <document>#<version>, never USER#, and are written only if absent', () => {
    expect(consentKey(SUBJECT, 'privacy', '2026-12-07')).toEqual({ pk: `CONSENT#${SUBJECT}`, sk: 'privacy#2026-12-07' });
    for (const [subject, document, version] of [['a#b', 'terms', '2026-12-07'], ['', 'terms', '2026-12-07'], [SUBJECT, 'dpa', '2026-12-07'], [SUBJECT, 'terms', '2026-12-7']] as const) {
      expect(() => consentKey(subject, document as 'terms', version), `${subject} ${document} ${version}`).toThrow();
    }
    expect(consentPut(SUBJECT, { document: 'terms', version: '2026-12-07', accepted_at: NOW.toISOString(), source: 'api', ip_hash: 'ab' })).toEqual({
      Item: { pk: { S: `CONSENT#${SUBJECT}` }, sk: { S: 'terms#2026-12-07' }, object: { S: 'consent' }, document: { S: 'terms' }, version: { S: '2026-12-07' }, accepted_at: { S: NOW.toISOString() }, source: { S: 'api' }, ip_hash: { S: 'ab' } },
      ConditionExpression: 'attribute_not_exists(pk)',
    });
    // The Ledger's TTL attribute is `ttl` (PR-14): an acceptance record must never carry it, or DynamoDB would delete it.
    expect(consentPut(SUBJECT, { document: 'terms', version: '2026-12-07', accepted_at: NOW.toISOString(), source: 'sign_up', ttl: 1 } as never).Item).not.toHaveProperty('ttl');
  });
  it('ignore an existing record, surface every other error, and read every page of the partition', async () => {
    const failed = new ConditionalCheckFailedException({ message: 'exists', $metadata: {} });
    const send = vi.fn().mockRejectedValueOnce(failed).mockResolvedValueOnce({}).mockRejectedValueOnce(Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' }));
    const store = dynamoConsents('Ledger', { send } as never);
    const record = { document: 'terms', version: '2026-12-07', accepted_at: NOW.toISOString(), source: 'sign_up' } as const;
    await expect(store.record(SUBJECT, [record, { ...record, document: 'privacy' }])).resolves.toBeUndefined();
    expect(send.mock.calls.map(call => call[0].input.TableName)).toEqual(['Ledger', 'Ledger']);
    await expect(store.record(SUBJECT, [record])).rejects.toThrow('throttled');
    const pages = vi.fn()
      .mockResolvedValueOnce({ Items: [{ document: { S: 'terms' }, version: { S: '2026-12-07' }, accepted_at: { S: NOW.toISOString() }, source: { S: 'sign_up' } }], LastEvaluatedKey: { pk: { S: 'x' } } })
      .mockResolvedValueOnce({ Items: [{ document: { S: 'privacy' }, version: { S: '2026-12-07' }, accepted_at: { S: NOW.toISOString() }, source: { S: 'api' }, ip_hash: { S: 'ab' } }, { document: { S: 'other' }, version: { S: 'x' } }] });
    const listed = await dynamoConsents('Ledger', { send: pages } as never).list(SUBJECT);
    expect(listed).toEqual([{ ...record }, { document: 'privacy', version: '2026-12-07', accepted_at: NOW.toISOString(), source: 'api', ip_hash: 'ab' }]);
    expect(pages.mock.calls[0]![0].input).toMatchObject({ KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: `CONSENT#${SUBJECT}` } }, ConsistentRead: true });
    expect(pages.mock.calls[1]![0].input.ExclusiveStartKey).toEqual({ pk: { S: 'x' } });
  });
});

describe('the IP hash key', () => {
  it('is read from the secret once, on first use, and again after a failed read', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue('secret-key');
    const hash = consentIpHasher({ CONSENT_IP_KEY_SECRET_ARN: 'arn:aws:secretsmanager:eu-south-1:111111111111:secret:openfatture/dev/consent-ip-key-AbCdEf' }, read);
    expect(read).not.toHaveBeenCalled();
    await expect(hash('192.0.2.10')).rejects.toThrow('unavailable');
    expect(await hash('192.0.2.10')).toBe(hmacIp(Buffer.from('secret-key'), '192.0.2.10'));
    expect(await hash('2001:db8::1')).toMatch(/^[0-9a-f]{64}$/);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('is required in production; locally a random per-process key is used', async () => {
    expect(() => consentIpHasher({ NODE_ENV: 'production' })).toThrow(/CONSENT_IP_KEY_SECRET_ARN/);
    expect(() => consentIpHasher({ AWS_LAMBDA_FUNCTION_NAME: 'api' })).toThrow(/CONSENT_IP_KEY_SECRET_ARN/);
    const local = consentIpHasher({});
    expect(await local('192.0.2.10')).toBe(await local('192.0.2.10'));
    expect(await local('192.0.2.10')).not.toBe(await consentIpHasher({})('192.0.2.10'));
  });
});
