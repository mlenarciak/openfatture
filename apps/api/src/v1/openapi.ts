import type { FastifyDynamicSwaggerOptions } from '@fastify/swagger';
import { jsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod';
import { CURRENT_API_VERSION } from './context.js';

/** @fastify/swagger options that document only `/v1` (the legacy `/api` routes stay out of the contract). */
export const openapiOptions: FastifyDynamicSwaggerOptions = {
  openapi: {
    openapi: '3.1.1',
    info: {
      title: 'OpenFatture API',
      version: CURRENT_API_VERSION,
      summary: 'API-first Italian e-invoicing (FatturaPA and SdI).',
      description: [
        'The public `/v1` contract. Hosted at `https://api.openfatture.com/v1`; a self-hosted deployment serves the same paths at `https://<host>/v1`.',
        '',
        'Errors are RFC 9457 problems (`application/problem+json`), in English or Italian by `Accept-Language` (English by default). Every response carries `Request-Id` (`req_…`) and echoes `OpenFatture-Version` (only `2026-12-01` exists).',
        '',
        'Changes inside `/v1` are additive: clients must tolerate unknown fields, enum values and problem codes.',
      ].join('\n'),
      contact: { name: 'OpenFatture', url: 'https://openfatture.com' },
      license: { name: 'AGPL-3.0-or-later (proposed)', identifier: 'AGPL-3.0-or-later' },
    },
    servers: [{ url: 'https://api.openfatture.com', description: 'Hosted OpenFatture' }],
    tags: [
      { name: 'Me', description: 'The credential of a request.' },
      { name: 'Meta', description: 'Reference data: code lists and fiscal rule packs. No credential is needed.' },
    ],
    components: {
      securitySchemes: {
        session: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'A dashboard session access token.' },
        api_key: { type: 'http', scheme: 'bearer', description: 'A secret API key, `of_test_…` or `of_live_…` (also accepted as the Basic username, for `curl -u`). Keys are not issued yet; a malformed key gets `401 api_key_malformed` before any lookup. Keys in the query string are refused.' },
      },
    },
  },
  hideUntagged: true,
  transform: document => document.url.startsWith('/v1/') ? jsonSchemaTransform(document) : { schema: { hide: true } as never, url: document.url },
  transformObject: jsonSchemaTransformObject,
};

type Operation = { parameters?: unknown[]; responses?: Record<string, { headers?: Record<string, unknown> }> };

/**
 * Finishes the generated document, deterministically so the committed file can be diffed in CI:
 * - adds what every `/v1` operation shares and route schemas cannot express: the `Accept-Language` and
 *   `OpenFatture-Version` request headers, and the `Request-Id`, `OpenFatture-Version` and `Content-Language`
 *   response headers;
 * - drops the component schemas no operation uses (the type provider emits an `…Input` twin of every schema).
 */
export function finishDocument(document: Record<string, any>) {
  document.components.parameters = {
    AcceptLanguage: { name: 'Accept-Language', in: 'header', required: false, description: 'Language of problem messages: `en` (default) or `it`.', schema: { type: 'string', examples: ['it'] } },
    OpenFattureVersion: { name: 'OpenFatture-Version', in: 'header', required: false, description: `API version. Only \`${CURRENT_API_VERSION}\` exists; any other value is refused with \`400 unsupported_version\`.`, schema: { type: 'string', enum: [CURRENT_API_VERSION] } },
  };
  document.components.headers = {
    RequestId: { description: 'The request ID (`req_…`); quote it to support.', schema: { type: 'string', pattern: '^req_[0-9A-HJKMNP-TV-Z]{26}$' } },
    OpenFattureVersion: { description: 'The API version that served the request.', schema: { type: 'string' } },
    ContentLanguage: { description: 'Language of the problem messages in the body.', schema: { type: 'string', enum: ['en', 'it'] } },
  };
  for (const item of Object.values<Record<string, Operation>>(document.paths ?? {})) {
    for (const operation of Object.values(item)) {
      operation.parameters = [...(operation.parameters ?? []), { $ref: '#/components/parameters/AcceptLanguage' }, { $ref: '#/components/parameters/OpenFattureVersion' }];
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        response.headers = {
          'Request-Id': { $ref: '#/components/headers/RequestId' },
          'OpenFatture-Version': { $ref: '#/components/headers/OpenFattureVersion' },
          ...(status === 'default' ? { 'Content-Language': { $ref: '#/components/headers/ContentLanguage' } } : {}),
        };
      }
    }
  }
  const schemas: Record<string, unknown> = document.components.schemas ?? {};
  for (let pruned = true; pruned;) {
    pruned = false;
    for (const name of Object.keys(schemas)) {
      const { [name]: _self, ...others } = schemas;
      const rest = JSON.stringify({ ...document, components: { ...document.components, schemas: others } });
      if (!rest.includes(`"#/components/schemas/${name}"`)) { delete schemas[name]; pruned = true; }
    }
  }
  return document;
}
