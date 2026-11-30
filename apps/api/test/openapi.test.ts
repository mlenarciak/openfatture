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
    expect(Object.keys(document.paths).sort()).toEqual(['/v1/me', '/v1/meta/codes/{list}', '/v1/meta/rules']);
    for (const operation of Object.values<any>(document.paths).flatMap(item => Object.values<any>(item))) {
      expect(operation['x-openfatture-scopes']).toEqual([]);
      expect(operation.responses.default.content['application/problem+json'].schema.$ref).toBe('#/components/schemas/Problem');
    }
    expect(document.paths['/v1/me'].get.security).toEqual([{ session: [] }]);
    expect(document.paths['/v1/meta/rules'].get.security).toEqual([]);
    expect(Object.keys(document.components.schemas).sort()).toEqual(['CodeList', 'Me', 'Problem', 'RulePack', 'RulePackList']);
    // The problem catalogue's codes stay strings in the contract: clients must tolerate new codes.
    expect(document.components.schemas.Problem.properties.code.enum).toBeUndefined();
    expect(Object.keys(PROBLEM_CATALOG).length).toBeGreaterThan(10);
  });
});
