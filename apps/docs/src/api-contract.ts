/** Build-time only. The published YAML and every operation page come from the version checked against Fastify in CI. */
import { parse } from 'yaml';
import type { Testing } from '../../api/src/v1/testing';
import yaml from '../../../openapi/openapi.v1.yaml?raw';
import type { Locale } from '@openfatture/domain/codes';

export { yaml };
export type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  description?: string;
  examples?: unknown[];
  default?: unknown;
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
};
type Parameter = { name: string; in: 'path' | 'query' | 'header'; description?: string; required?: boolean; schema: Schema };
type Content = Record<string, {schema?: Schema; example?: unknown; examples?: Record<string, { value?: unknown }> }>;
type ApiOperation = {
  operationId: string; tags: string[]; summary: string; description?: string;
  security: Record<string, string[]>[];
  parameters?: (Parameter | { $ref: string })[];
  'x-i18n'?: { it: { summary: string } };
  'x-openfatture-scopes'?: string[];
  'x-openfatture-testing': Testing;
  requestBody?: { required?: boolean; content: Content };
  responses: Record<string, { description: string; content?: Content; headers?: Record<string, unknown> }>;
};
type Contract = {
  info: { version: string }; openapi: string;
  components: { schemas: Record<string, Schema>; parameters: Record<string, Parameter> };
  paths: Record<string, Record<string, ApiOperation>>;
};
const spec: Contract = parse(yaml);
export const version = spec.info.version;
export const openapi = spec.openapi;
export const downloadUrl = '/docs/openapi.v1.yaml';

const titles: Record<string, string> = {
  listRulePacks: 'Elenca le versioni delle regole fiscali',
  createSession: 'Avvia una sessione dal codice di accesso',
  refreshSession: 'Rinnova la sessione',
  deleteSession: 'Chiudi la sessione',
  retrieveCodeList: 'Leggi una tabella di codici FatturaPA',
  validateFatturapa: 'Valida un file FatturaPA',
  renderFatturapa: 'Genera un file FatturaPA',
  retrieveMyConsents: 'Verifica le accettazioni dei testi legali',
  recordMyConsents: 'Registra l’accettazione dei testi legali',
};
export const groups: Record<string, string> = {
  Communications: 'Messaggi ai clienti', Books: 'Prospetti mensili', Collections: 'Incassi e pagamenti', Apps: 'App e consumi', Purchases: 'Acquisti', History: 'Storico', Events: 'Eventi e webhook', Invoices: 'Fatture', Team: 'Team', 'API keys': 'Chiavi API', Companies: 'Attività e profili', Customers: 'Clienti', Products: 'Listino', Lookups: 'Ricerche',
  'Test helpers': 'Simulatore', FatturaPA: 'FatturaPA', Me: 'Identità e consensi', Session: 'Sessione', Meta: 'Codici e versioni',
};

function resolve<T>(ref: string, area: string, collection: Record<string, T>): T {
  const resolved = collection[ref.slice(area.length)];
  if (!ref.startsWith(area) || !resolved) throw new Error('Unresolved OpenAPI reference ' + ref);
  return resolved;
}
export const schemaOf = (value: Schema): Schema => value.$ref ? resolve(value.$ref, '#/components/schemas/', spec.components.schemas) : value;
export const variants = (schema: Schema) => schema.oneOf ?? schema.anyOf ?? schema.allOf;
export function typeOf(value: Schema, depth = 0): string {
  if (value.$ref) return value.$ref.split('/').pop()!;
  if (value.const !== undefined) return JSON.stringify(value.const);
  if (value.enum) return value.enum.map(item => JSON.stringify(item)).join(' | ');
  const alternatives = variants(value);
  if (depth < 2 && alternatives && alternatives.length < 5) {
    return [...new Set(alternatives.map(entry => typeOf(entry, depth + 1)))].join(value.allOf ? ' & ' : ' | ');
  }
  if (value.items && depth < 2) return typeOf(value.items, depth + 1) + '[]';
  return [Array.isArray(value.type) ? value.type.join(' | ') : value.type ?? (alternatives ? 'union' : 'any'), value.format].filter(Boolean).join(' · ');
}

export const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).filter(([method]) => /^(get|post|patch|put|delete|head|options|trace)$/.test(method)).map(([method, op]) => {
    const id = op.operationId;
    const it = op['x-i18n']?.it?.summary ?? titles[id];
    const group = op.tags[0]!;
    if (!it || !groups[group]) throw new Error('Translate the new API operation and group ' + id);
    if (!op['x-openfatture-testing']?.exercise?.it || !op['x-openfatture-testing'].exercise.en) throw new Error('Review test effects for ' + id);
    const parameters = (op.parameters ?? []).map(item => '$ref' in item ? resolve(item.$ref, '#/components/parameters/', spec.components.parameters) : item);
    const slug = id.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    const auth = [...new Set(op.security.flatMap(scheme => Object.keys(scheme)))];
    return { ...op, id, group, method: method.toUpperCase(), parameters, path, slug, auth, title: { it, en: op.summary } };
  }));
export type Operation = typeof operations[number];
export const operationHref = (locale: Locale, operation: Operation) => '/docs/' + locale + '/api/operations/' + operation.slug + '/';
export const groupName = (locale: Locale, name: string) => locale === 'it' ? groups[name]! : name;

export function mediaTypes(content: Content = {}) {
  return Object.entries(content).map(([type, media]) => {
    const schema = media.schema ? schemaOf(media.schema) : undefined;
    const name = media.schema?.$ref?.split('/').pop();
    const examples = [media.example, ...Object.values(media.examples ?? {}).map(item => item.value), ...schema?.examples ?? []]
      .filter(example => example != null);
    return { type, name, schema, examples };
  });
}
