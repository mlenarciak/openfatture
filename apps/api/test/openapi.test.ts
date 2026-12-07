import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generateOpenApi, OPENAPI_FILE } from '../scripts/openapi.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';

describe('the committed /v1 OpenAPI document', () => {
  it('matches what the route schemas generate (npm run openapi:gen)', async () => {
    expect(readFileSync(OPENAPI_FILE, 'utf8'), 'run `npm run openapi:gen` and commit openapi/openapi.v1.yaml').toBe(await generateOpenApi());
  });
  it('is OpenAPI 3.1, documents only /v1, and gives every operation scopes and a problem+json default', () => {
    const document = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    expect(document.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(document.paths).sort()).toEqual(['/v1/fatturapa/render', '/v1/fatturapa/validate', '/v1/me', '/v1/me/consents', '/v1/meta/codes/{list}', '/v1/meta/rules', '/v1/session', '/v1/session/logout', '/v1/session/refresh']);
    for (const operation of Object.values<any>(document.paths).flatMap(item => Object.values<any>(item))) {
      expect(operation['x-openfatture-scopes']).toEqual([]);
      expect(operation.responses.default.content['application/problem+json'].schema.$ref).toBe('#/components/schemas/Problem');
    }
    expect(document.paths['/v1/me'].get.security).toEqual([{ session: [] }, { api_key: [] }, { api_key_basic: [] }]);
    expect(Object.keys(document.components.securitySchemes).sort()).toEqual(['api_key', 'api_key_basic', 'session', 'session_cookie']);
    expect(document.components.securitySchemes.session_cookie).toMatchObject({ type: 'apiKey', in: 'cookie', name: '__Host-of_rt' });
    expect(document.paths['/v1/meta/rules'].get.security).toEqual([]);
    expect(document.paths['/v1/session'].post.security).toEqual([]);
    expect(document.paths['/v1/session/refresh'].post.security).toEqual([{ session_cookie: [] }]);
    expect(document.paths['/v1/session/logout'].post.security).toEqual([{ session_cookie: [] }, {}]);
    expect(document.components.parameters.OpenFattureCsrf).toMatchObject({ in: 'header', name: 'OpenFatture-CSRF', required: true, schema: { enum: ['1'] } });
    for (const path of ['/v1/session', '/v1/session/refresh', '/v1/session/logout']) {
      const operation = document.paths[path].post;
      expect(operation.parameters[0]).toEqual({ $ref: '#/components/parameters/OpenFattureCsrf' });
      for (const [status, response] of Object.entries<{ headers: Record<string, unknown> }>(operation.responses)) expect(Boolean(response.headers['Set-Cookie']), `${path} ${status}`).toBe(['200', '204', '401'].includes(status));
    }
    expect(document.paths['/v1/me'].get.responses['200'].headers['Set-Cookie']).toBeUndefined();
    expect(document.paths['/v1/session/refresh'].post.responses['401'].headers['Set-Cookie']).toEqual({ $ref: '#/components/headers/SetSessionCookie' });
    expect(Object.keys(document.components.schemas).sort()).toEqual(['CodeList', 'ConsentRequest', 'ConsentStatus', 'FatturapaIssue', 'FatturapaRender', 'FatturapaRenderRequest', 'FatturapaValidateRequest', 'FatturapaValidation', 'Me', 'Problem', 'RulePack', 'RulePackList', 'Session']);
    // Sessions only: acceptance records belong to a person, and an API key has none (PR-24).
    for (const method of ['get', 'post']) expect(document.paths['/v1/me/consents'][method].security).toEqual([{ session: [] }]);
    // The problem catalogue's codes stay strings in the contract: clients must tolerate new codes.
    expect(document.components.schemas.Problem.properties.code.enum).toBeUndefined();
    expect(Object.keys(PROBLEM_CATALOG).length).toBeGreaterThan(10);
  });
  it('keeps every response schema open, so additive /v1 changes never break a validating client', () => {
    const document = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const closed = (node: unknown, path: string): string[] => node && typeof node === 'object'
      ? Object.entries(node).flatMap(([key, value]) => key === 'additionalProperties' && value === false ? [path] : closed(value, `${path}/${key}`))
      : [];
    // Request bodies stay closed (an unknown field is refused); everything a response reaches is open.
    const requests = new Set(Object.keys(document.components.schemas).filter(name => name.endsWith('Request')));
    const responses = Object.fromEntries(Object.entries(document.components.schemas).filter(([name]) => !requests.has(name)));
    expect(closed(responses, '#/components/schemas')).toEqual([]);
    expect(closed(Object.values<any>(document.paths).flatMap(item => Object.values<any>(item).map(operation => operation.responses)), '#/paths')).toEqual([]);
    expect(closed(document.components.schemas.FatturapaValidateRequest, 'request')).toEqual(['request']);
    expect(closed(document.paths['/v1/session'].post.requestBody, 'request')).toEqual(['request/content/application/json/schema']);
    expect(document.components.schemas.RulePackList.required).toEqual(expect.arrayContaining(['object', 'data', 'has_more', 'next_cursor']));
  });
  it('reads the same under YAML 1.1 parsers (PyYAML, js-yaml 3): date-like strings are quoted', () => {
    const text = readFileSync(OPENAPI_FILE, 'utf8');
    expect(parse(text, { version: '1.1' })).toEqual(parse(text));
    const document = parse(text, { version: '1.1' });
    expect(document.info.version).toBe('2026-12-01');
    expect(document.components.parameters.OpenFattureVersion.schema.enum).toEqual(['2026-12-01']);
    // The check is meaningful: an unquoted date is a Date under YAML 1.1.
    expect(parse('version: 2026-12-01', { version: '1.1' }).version).toBeInstanceOf(Date);
  });
});
