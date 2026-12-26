import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { testingGuide, type Testing } from '../src/v1/testing.js';
import { generateOpenApi, OPENAPI_FILE } from '../scripts/openapi.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';

/**
 * The members a JSON Schema requires that `value` lacks, recursively through `$ref`, `properties`, `items` and the
 * `oneOf`/`anyOf` branch that fits best: a small check of the examples against what the document promises.
 */
function missingRequired(document: any, schema: any, value: unknown, at = ''): string[] {
  if (schema?.$ref) return missingRequired(document, document.components.schemas[schema.$ref.split('/').pop()], value, at);
  const branches = schema?.oneOf ?? schema?.anyOf;
  if (branches) return branches.map((branch: unknown) => missingRequired(document, branch, value, at)).sort((a: string[], b: string[]) => a.length - b.length)[0];
  if (Array.isArray(value)) return schema?.items ? value.flatMap((item, index) => missingRequired(document, schema.items, item, `${at}/${index}`)) : [];
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const missing = (schema?.required ?? []).filter((name: string) => !(name in record)).map((name: string) => `${at}/${name}`);
  return [...missing, ...Object.entries(schema?.properties ?? {}).flatMap(([name, member]) => name in record ? missingRequired(document, member, record[name], `${at}/${name}`) : [])];
}

describe('the committed /v1 OpenAPI document', () => {
  it('matches what the route schemas generate (npm run openapi:gen)', async () => {
    expect(readFileSync(OPENAPI_FILE, 'utf8'), 'run `npm run openapi:gen` and commit openapi/openapi.v1.yaml').toBe(await generateOpenApi());
  }, 15_000); // Generate and serialize the entire contract. Leave headroom for concurrent worker builds in CI.
  it('resolves every schema link, including the invoice input embedded in a quote', () => {
    const document = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const schemas = document.components.schemas;
    expect(schemas.QuoteCreateRequest.properties.offer.$ref).toBe('#/components/schemas/InvoiceCreateRequest');
    const names = new Set([...JSON.stringify(document).matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map(entry => entry[1]));
    expect([...names].filter(name => !Object.hasOwn(schemas, name!))).toEqual([]);
  });
  it('keeps company and mode mandatory on every register handover operation', () => {
    const { paths } = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    for (const [path, methods] of Object.entries(paths)) {
      if (!path.startsWith('/v1/numbering_openings')) continue;
      for (const op of Object.values(methods as Record<string, { parameters: unknown[] }>)) {
        for (const name of ['OpenFatture-Company', 'OpenFatture-Mode']) {
          expect(op.parameters).toContainEqual(expect.objectContaining({ name, required: true }));
        }
      }
    }
  });
  it('classifies every test effect, disallows fallbacks and highlights live services and shared access', () => {
    const paths = parse(readFileSync(OPENAPI_FILE, 'utf8')).paths as Record<string, Record<string, {
      operationId: string; 'x-openfatture-testing': Testing;
    }>>;
    const all = Object.entries(paths).flatMap(([path, group]) => Object.values(group).map(op => ({ path, op })));
    const ids = all.map(({ op }) => op.operationId);
    const guide = testingGuide(ids);
    expect(() => testingGuide([...ids, 'newRoute'])).toThrow('Missing API testing guidance for newRoute');
    expect(() => testingGuide(ids.slice(1))).toThrow('Obsolete or duplicate testing entry');
    expect(() => testingGuide([...ids, ids[0]!])).toThrow('Repeated OpenAPI operation ID');
    for (const { op, path } of all) {
      const row = op['x-openfatture-testing'];
      expect(row).toEqual(guide.get(op.operationId));
      expect(row.partition === 'live_only').toBe(row.test_effect === 'unavailable');
      if (path.startsWith('/v1/test_helpers/')) expect(row.partition).toBe('test_only');
      expect(row.exercise.en.length).toBeGreaterThan(20);
      expect(row.exercise.it.length).toBeGreaterThan(20);
      expect(row.exercise.en).not.toBe(row.exercise.it);
    }
    for (const id of ['lookupVatNumber', 'testWebhookEndpoint', 'replayWebhookDelivery', 'redeliverEvent']) {
      expect(guide.get(id)?.test_effect).toBe('external');
    }
    for (const id of ['inviteMember', 'removeMember', 'createApiKey', 'revokeApiKey', 'revokeAppInstallation']) {
      expect(guide.get(id)?.test_effect).toBe('shared');
    }
    for (const id of ['downloadTransmissionFile', 'listReceivedInvoices', 'downloadReceivedInvoice', 'getVatReview', 'resetTestProfileFromLive']) {
      expect(guide.get(id)?.partition).toBe('live_only');
    }
    expect(guide.get('sendInvoice')).toMatchObject({ partition: 'per_mode', test_effect: 'simulated' });
  });
  it('has component examples that hold every member their schemas require', () => {
    const document = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    for (const [name, schema] of Object.entries<any>(document.components.schemas)) {
      for (const example of schema.examples ?? []) expect(missingRequired(document, schema, example), name).toEqual([]);
    }
  });
  it('is OpenAPI 3.1, documents only /v1, and gives every operation scopes and a problem+json default', () => {
    const document = parse(readFileSync(OPENAPI_FILE, 'utf8'));
    expect(document.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(document.paths).sort()).toEqual([
      '/v1/api_keys', '/v1/api_keys/{key}', '/v1/api_keys/{key}/roll', '/v1/app_installations', '/v1/app_installations/{id}',
      '/v1/companies', '/v1/companies/{company}/access_events', '/v1/companies/{company}/access_report', '/v1/companies/{company}/invitations', '/v1/companies/{company}/invitations/{invitation}', '/v1/companies/{company}/members', '/v1/companies/{company}/members/{subject}', '/v1/companies/{id}', '/v1/company', '/v1/company/profile', '/v1/company/profile/test/reset_from_live', '/v1/company/vat_review', '/v1/company/vat_review/uploads', '/v1/customers', '/v1/customers/{id}',
      '/v1/delivery_billings', '/v1/delivery_billings/preview', '/v1/delivery_billings/{id}',
      '/v1/delivery_notes', '/v1/delivery_notes/{id}', '/v1/delivery_notes/{id}/billings', '/v1/delivery_notes/{id}/cancel', '/v1/delivery_notes/{id}/dispatch', '/v1/delivery_notes/{id}/issue', '/v1/delivery_notes/{id}/pdf', '/v1/delivery_notes/{id}/revisions',
      '/v1/events', '/v1/events/{id}', '/v1/events/{id}/redeliver',
      '/v1/exports', '/v1/exports/{id}',
      '/v1/fatturapa/render', '/v1/fatturapa/validate',
      '/v1/foreign_purchases', '/v1/foreign_purchases/preview', '/v1/foreign_purchases/{id}',
      '/v1/invoice_imports', '/v1/invoice_imports/{id}', '/v1/invoice_imports/{id}/credit_basis', '/v1/invoice_imports/{id}/credit_note', '/v1/invoice_imports/{id}/credit_reviews', '/v1/invoice_imports/{id}/files/{index}', '/v1/invoice_submissions/preview', '/v1/invoices', '/v1/invoices/preview', '/v1/invoices/summary', '/v1/invoices/validate', '/v1/invoices/{id}',
      '/v1/invoices/{id}/communications', '/v1/invoices/{id}/communications/preview', '/v1/invoices/{id}/communications/{message}/draft', '/v1/invoices/{id}/communications/{message}/observations',
      '/v1/invoices/{id}/credit_note', '/v1/invoices/{id}/debit_note', '/v1/invoices/{id}/finalize', '/v1/invoices/{id}/payments', '/v1/invoices/{id}/pdf', '/v1/invoices/{id}/proforma.pdf', '/v1/invoices/{id}/reopen', '/v1/invoices/{id}/send', '/v1/invoices/{id}/transmissions', '/v1/invoices/{id}/transmissions/{attempt}/customer_notices', '/v1/invoices/{id}/transmissions/{attempt}/files/{kind}', '/v1/invoices/{id}/void', '/v1/invoices/{id}/xml', '/v1/live_workspace', '/v1/lookups/vat', '/v1/me', '/v1/me/consents', '/v1/me/invitations', '/v1/me/invitations/{invitation}/accept', '/v1/me/invitations/{invitation}/decline', '/v1/meta/codes/{list}', '/v1/meta/rules', '/v1/meta/sandbox',
      '/v1/numbering_openings', '/v1/numbering_openings/{id}', '/v1/numbering_openings/{id}/approve', '/v1/numbering_series',
      '/v1/open_items', '/v1/open_items/{id}', '/v1/open_items/{id}/holds', '/v1/payment_reconciliations', '/v1/payments/{id}/reconciliation', '/v1/period_exports', '/v1/period_exports/{id}',
      '/v1/preservation', '/v1/preservation/items/{id}', '/v1/preservation/items/{id}/observations', '/v1/preservation/policies', '/v1/preservation/records',
      '/v1/products', '/v1/products/{id}',
      '/v1/purchase_inbox/search', '/v1/purchase_inbox/summary', '/v1/purchases', '/v1/purchases/{id}', '/v1/purchases/{id}/classifications', '/v1/purchases/{id}/payments',
      '/v1/quotes', '/v1/quotes/{id}', '/v1/quotes/{id}/decisions', '/v1/quotes/{id}/draft', '/v1/quotes/{id}/pdf',
      '/v1/received_invoices', '/v1/received_invoices/{id}', '/v1/received_invoices/{id}/files/{kind}', '/v1/received_invoices/{id}/reviews', '/v1/received_invoices/{id}/xml',
      '/v1/receiving_route', '/v1/receiving_route/registrations',
      '/v1/recurring_invoices', '/v1/recurring_invoices/preview', '/v1/recurring_invoices/{id}', '/v1/recurring_invoices/{id}/actions', '/v1/recurring_invoices/{id}/automation', '/v1/recurring_invoices/{id}/drafts',
      '/v1/request_logs', '/v1/request_logs/{id}',
      '/v1/self_invoices', '/v1/self_invoices/{id}',
      '/v1/session', '/v1/session/logout', '/v1/session/refresh',
      '/v1/statement_exports', '/v1/statement_exports/{id}', '/v1/statement_movements', '/v1/statement_movements/{id}', '/v1/statement_movements/{id}/adjustments', '/v1/test_helpers/invoice_submissions',
      '/v1/test_helpers/invoice_submissions/{id}', '/v1/test_helpers/invoice_submissions/{id}/file', '/v1/test_helpers/invoices/{id}/sdi_notifications', '/v1/test_helpers/received_invoices',
      '/v1/test_helpers/self_invoices/{id}/simulations', '/v1/test_helpers/self_invoices/{id}/simulations/{attempt}/xml', '/v1/test_mail',
      '/v1/transmission_exceptions', '/v1/transmission_exceptions/summary', '/v1/transmission_exceptions/{id}', '/v1/transmission_exceptions/{id}/acknowledge', '/v1/usage', '/v1/usage/summary',
      '/v1/webhook_deliveries', '/v1/webhook_deliveries/{id}', '/v1/webhook_deliveries/{id}/replay',
      '/v1/webhook_endpoints', '/v1/webhook_endpoints/{id}', '/v1/webhook_endpoints/{id}/roll_secret', '/v1/webhook_endpoints/{id}/test', '/v1/webhook_notifications',
    ]);
    // The least scope a key needs, as the authorization matrix checks it (src/v1/authz.ts, where a write scope of
    // customers or products also reads them).
    const scopes: Record<string, string[]> = {
      'post /v1/invoice_imports': ['exports:read', 'invoice_imports:write'], 'get /v1/invoice_imports': ['exports:read'],
      'post /v1/invoice_imports/{id}/credit_note': ['exports:read', 'invoices:read', 'invoices:write', 'invoices:send'],
      'get /v1/invoice_imports/{id}/credit_basis': ['exports:read', 'invoices:read'],
      'get /v1/invoice_imports/{id}/credit_reviews': ['exports:read', 'invoices:read'], 'post /v1/invoice_imports/{id}/credit_reviews': [],
      'get /v1/invoice_imports/{id}': ['exports:read'], 'get /v1/invoice_imports/{id}/files/{index}': ['exports:read'],
      'post /v1/exports': ['exports:read'], 'get /v1/exports/{id}': ['exports:read'],
      'post /v1/invoice_submissions/preview': ['invoices:read', 'invoice_submissions:read'],
      'get /v1/invoices/{id}/transmissions/{attempt}/customer_notices': ['invoices:read', 'communications:read'],
      'post /v1/invoices/{id}/transmissions/{attempt}/customer_notices': ['invoices:read', 'communications:write', 'transmissions:write'],
      'get /v1/transmission_exceptions/summary': ['invoices:read'],
      'get /v1/transmission_exceptions': ['invoices:read'], 'get /v1/transmission_exceptions/{id}': ['invoices:read'],
      'post /v1/transmission_exceptions/{id}/acknowledge': ['invoices:read', 'transmissions:write'],
      'get /v1/events': ['events:read'], 'get /v1/events/{id}': ['events:read'], 'post /v1/events/{id}/redeliver': ['webhooks:replay'],
      'get /v1/webhook_deliveries': ['webhooks:write', 'webhooks:replay'], 'get /v1/webhook_deliveries/{id}': ['webhooks:write', 'webhooks:replay'],
      'post /v1/webhook_deliveries/{id}/replay': ['webhooks:replay'],
      'get /v1/webhook_endpoints': ['webhooks:write', 'webhooks:replay'], 'get /v1/webhook_endpoints/{id}': ['webhooks:write', 'webhooks:replay'],
      'post /v1/webhook_endpoints': ['webhooks:write'], 'delete /v1/webhook_endpoints/{id}': ['webhooks:write'],
      'patch /v1/webhook_endpoints/{id}': ['webhooks:write'], 'post /v1/webhook_endpoints/{id}/roll_secret': ['webhooks:write'],
      'post /v1/webhook_endpoints/{id}/test': ['webhooks:write'],
      'get /v1/webhook_notifications': [], 'post /v1/webhook_notifications': [],
      'get /v1/numbering_series': ['invoices:read'], 'post /v1/numbering_series': ['company:write'],
      'post /v1/period_exports': ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'],
      'get /v1/preservation': ['exports:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/preservation/records': ['exports:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/preservation/items/{id}': ['exports:read', 'invoices:read', 'received_invoices:read'],
      'post /v1/preservation/policies': [], 'post /v1/preservation/items/{id}/observations': [],
      'get /v1/period_exports': ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'],
      'get /v1/period_exports/{id}': ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'],
      'get /v1/invoices/{id}/communications': ['invoices:read', 'communications:read'],
      'post /v1/invoices/{id}/communications': ['invoices:read', 'communications:write'],
      'post /v1/invoices/{id}/communications/preview': ['invoices:read', 'communications:write'],
      'post /v1/invoices/{id}/communications/{message}/observations': ['invoices:read', 'communications:write'],
      'get /v1/invoices/{id}/communications/{message}/draft': ['invoices:read', 'communications:write'],
      'get /v1/test_mail': ['invoices:read', 'communications:read'],
      'post /v1/delivery_billings': ['delivery_notes:write', 'invoices:write', 'customers:read'],
      'post /v1/delivery_billings/preview': ['delivery_notes:read', 'invoices:read', 'customers:read'],
      'get /v1/delivery_billings/{id}': ['delivery_notes:read', 'invoices:read'],
      'get /v1/delivery_notes/{id}/billings': ['delivery_notes:read', 'invoices:read'],
      'get /v1/delivery_notes': ['delivery_notes:read'],
      'post /v1/delivery_notes': ['delivery_notes:write', 'customers:read'],
      'get /v1/delivery_notes/{id}/pdf': ['delivery_notes:read'],
      'get /v1/delivery_notes/{id}': ['delivery_notes:read'],
      'post /v1/delivery_notes/{id}/revisions': ['delivery_notes:write', 'customers:read'],
      'post /v1/delivery_notes/{id}/cancel': ['delivery_notes:write'],
      'post /v1/delivery_notes/{id}/issue': ['delivery_notes:issue', 'customers:read'],
      'post /v1/delivery_notes/{id}/dispatch': ['delivery_notes:issue'],
      'get /v1/foreign_purchases': ['self_invoices:read', 'company:read'],
      'post /v1/foreign_purchases': ['self_invoices:write', 'company:read'],
      'post /v1/foreign_purchases/preview': ['self_invoices:read', 'company:read'],
      'get /v1/foreign_purchases/{id}': ['self_invoices:read', 'company:read'],
      'get /v1/self_invoices': ['self_invoices:read', 'company:read'],
      'get /v1/self_invoices/{id}': ['self_invoices:read', 'company:read'],
      'get /v1/request_logs': [], 'get /v1/request_logs/{id}': [],
      'get /v1/recurring_invoices': ['recurring_invoices:read', 'invoices:read'],
      'post /v1/recurring_invoices': ['recurring_invoices:write', 'invoices:write', 'customers:read'],
      'post /v1/recurring_invoices/preview': ['recurring_invoices:read', 'invoices:read', 'customers:read'],
      'get /v1/recurring_invoices/{id}': ['recurring_invoices:read', 'invoices:read'],
      'post /v1/recurring_invoices/{id}/actions': ['recurring_invoices:write', 'invoices:read'],
      'post /v1/recurring_invoices/{id}/drafts': ['recurring_invoices:write', 'invoices:write', 'customers:read'],
      'get /v1/quotes': ['quotes:read'],
      'post /v1/quotes': ['quotes:write', 'invoices:read'],
      'get /v1/quotes/{id}': ['quotes:read'],
      'get /v1/quotes/{id}/pdf': ['quotes:read'],
      'post /v1/quotes/{id}/decisions': ['quotes:decide'],
      'post /v1/quotes/{id}/draft': ['quotes:write', 'invoices:write'],
      'get /v1/payment_reconciliations': ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/payments/{id}/reconciliation': ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/statement_exports': ['exports:read', 'statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'post /v1/statement_exports': ['exports:read', 'statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/statement_exports/{id}': ['exports:read', 'statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/statement_movements/{id}/adjustments': ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'post /v1/statement_movements/{id}/adjustments': ['statements:write', 'collections:write', 'invoices:read', 'received_invoices:read'],
      'get /v1/statement_movements': ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'post /v1/statement_movements': ['statements:write', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/statement_movements/{id}': ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/open_items': ['collections:read', 'invoices:read', 'received_invoices:read'],
      'get /v1/open_items/{id}': ['collections:read', 'invoices:read', 'received_invoices:read'],
      'post /v1/open_items/{id}/holds': ['collections:write', 'invoices:read', 'received_invoices:read'],
      'get /v1/invoices/{id}/payments': ['collections:read', 'invoices:read'], 'post /v1/invoices/{id}/payments': ['collections:write', 'invoices:read'],
      'get /v1/purchase_inbox/summary': ['received_invoices:read'],
      'post /v1/purchase_inbox/search': ['received_invoices:read'],
      'get /v1/purchases/{id}/classifications': ['received_invoices:read'],
      'post /v1/purchases/{id}/classifications': ['received_invoices:read', 'received_invoices:review'],
      'get /v1/purchases/{id}/payments': ['collections:read', 'received_invoices:read'], 'post /v1/purchases/{id}/payments': ['collections:write', 'received_invoices:read'],
      'get /v1/usage': ['usage:read'], 'get /v1/usage/summary': ['usage:read'],
      'get /v1/purchases': ['received_invoices:read'], 'get /v1/purchases/{id}': ['received_invoices:read'],
      'get /v1/received_invoices/{id}': ['received_invoices:read'], 'get /v1/received_invoices/{id}/files/{kind}': ['received_invoices:read'],
      'get /v1/received_invoices/{id}/reviews': ['received_invoices:read'], 'post /v1/received_invoices/{id}/reviews': ['received_invoices:read', 'received_invoices:review'],
      'get /v1/test_helpers/invoice_submissions': ['invoices:read', 'invoice_submissions:read'],
      'post /v1/test_helpers/invoice_submissions': ['invoices:read', 'invoice_submissions:read', 'invoices:issue'],
      'get /v1/test_helpers/invoice_submissions/{id}': ['invoices:read', 'invoice_submissions:read'],
      'get /v1/test_helpers/invoice_submissions/{id}/file': ['invoices:read', 'invoice_submissions:read'],
      'get /v1/test_helpers/self_invoices/{id}/simulations': ['self_invoices:read', 'company:read'],
      'post /v1/test_helpers/self_invoices/{id}/simulations': ['self_invoices:write', 'company:read'],
      'get /v1/test_helpers/self_invoices/{id}/simulations/{attempt}/xml': ['self_invoices:read', 'company:read'],
      'get /v1/test_helpers/received_invoices': ['received_invoices:read'], 'post /v1/test_helpers/received_invoices': ['received_invoices:read', 'received_invoices:review'],
      'get /v1/receiving_route': ['company:read', 'received_invoices:read'],
      'get /v1/receiving_route/registrations': [], 'post /v1/receiving_route/registrations': [],
      'get /v1/received_invoices': ['received_invoices:read'], 'get /v1/received_invoices/{id}/xml': ['received_invoices:read'],
      'get /v1/invoices/{id}/transmissions/{attempt}/files/{kind}': ['invoices:read'],
      'get /v1/api_keys': ['keys:read'], 'post /v1/api_keys': ['keys:create'], 'get /v1/api_keys/{key}': ['keys:read'],
      'post /v1/api_keys/{key}/roll': ['keys:rotate'], 'delete /v1/api_keys/{key}': ['keys:revoke'],
      'get /v1/companies/{company}/members': ['members:read'], 'get /v1/companies/{company}/invitations': ['members:read'],
      'post /v1/companies/{company}/invitations': ['members:invite'], 'delete /v1/companies/{company}/invitations/{invitation}': ['members:invite'],
      'patch /v1/companies/{company}/members/{subject}': ['members:write'], 'delete /v1/companies/{company}/members/{subject}': ['members:write'],
      'post /v1/companies': ['companies:write'], 'get /v1/companies': ['companies:read'], 'get /v1/companies/{id}': ['company:read'], 'patch /v1/companies/{id}': ['company:write'],
      'get /v1/company': ['company:read'], 'patch /v1/company': ['company:write'], 'get /v1/company/profile': ['company:read'], 'patch /v1/company/profile': ['company:write'],
      'post /v1/company/profile/test/reset_from_live': ['company:write'],
      'post /v1/customers': ['customers:write'], 'get /v1/customers': ['customers:read'], 'get /v1/customers/{id}': ['customers:read'], 'patch /v1/customers/{id}': ['customers:write'], 'delete /v1/customers/{id}': ['customers:write'],
      'post /v1/products': ['products:write'], 'get /v1/products': ['products:read'], 'get /v1/products/{id}': ['products:read'], 'patch /v1/products/{id}': ['products:write'], 'delete /v1/products/{id}': ['products:write'],
      'post /v1/invoices': ['invoices:write'], 'get /v1/invoices': ['invoices:read'], 'get /v1/invoices/{id}': ['invoices:read'], 'patch /v1/invoices/{id}': ['invoices:write'], 'delete /v1/invoices/{id}': ['invoices:write'],
      'post /v1/invoices/preview': ['invoices:read'], 'post /v1/invoices/validate': ['invoices:read'],
      'post /v1/invoices/{id}/credit_note': ['invoices:write', 'invoices:send'], 'post /v1/invoices/{id}/debit_note': ['invoices:write', 'invoices:send'],
      'post /v1/invoices/{id}/finalize': ['invoices:issue'], 'post /v1/invoices/{id}/reopen': ['invoices:issue'], 'post /v1/invoices/{id}/void': ['invoices:issue'],
      'get /v1/invoices/{id}/pdf': ['invoices:read'], 'get /v1/invoices/{id}/proforma.pdf': ['invoices:read'],
      'get /v1/invoices/{id}/xml': ['invoices:read'], 'get /v1/invoices/summary': ['invoices:read'],
      'post /v1/invoices/{id}/send': ['invoices:send'], 'get /v1/invoices/{id}/transmissions': ['invoices:read'], 'post /v1/test_helpers/invoices/{id}/sdi_notifications': ['invoices:send'],
    };
    for (const [path, item] of Object.entries<any>(document.paths)) for (const [method, operation] of Object.entries<any>(item)) {
      expect(operation['x-openfatture-scopes'], `${method} ${path}`).toEqual(scopes[`${method} ${path}`] ?? []);
      expect(operation.responses.default.content['application/problem+json'].schema.$ref).toBe('#/components/schemas/Problem');
      // The company routes and /v1/me carry their Italian summary (PR-25).
      if (/^\/v1\/(compan|customers|products|lookups|invoices|numbering_series|numbering_openings)/.test(path) || path === '/v1/me') expect(operation['x-i18n']?.it?.summary, `${method} ${path}`).toMatch(/\S/);
    }
    for (const [method, path] of [['get', '/v1/company'], ['patch', '/v1/company/profile'], ['post', '/v1/company/profile/test/reset_from_live'], ['post', '/v1/customers'], ['delete', '/v1/products/{id}'], ['patch', '/v1/invoices/{id}']]) {
      expect(document.paths[path][method].parameters).toEqual(expect.arrayContaining([{ $ref: '#/components/parameters/OpenFattureCompany' }, { $ref: '#/components/parameters/OpenFattureMode' }]));
    }
    // The company routes' headers: Idempotency-Key in, Location, Idempotent-Replayed and Link out; merge patches.
    for (const [path, status] of Object.entries({
      '/v1/invoices': '201', '/v1/invoices/{id}/credit_note': '201', '/v1/invoices/{id}/debit_note': '201',
      '/v1/invoices/{id}/finalize': '200', '/v1/invoices/{id}/send': '200',
    })) {
      const command = document.paths[path].post;
      expect(command.parameters, path).toContainEqual({ $ref: '#/components/parameters/IdempotencyKey' });
      expect(Object.keys(command.responses[status].headers), path).toContain('Idempotent-Replayed');
    }
    const create = document.paths['/v1/companies'].post;
    expect(create.parameters).toContainEqual({ $ref: '#/components/parameters/IdempotencyKey' });
    expect(Object.keys(create.responses['201'].headers)).toEqual(expect.arrayContaining(['Location', 'Idempotent-Replayed']));
    expect(Object.keys(document.paths['/v1/companies'].get.responses['200'].headers)).toContain('Link');
    expect(Object.keys(document.paths['/v1/company/profile'].patch.requestBody.content)).toEqual(['application/json', 'application/merge-patch+json']);
    for (const name of ['Location', 'IdempotentReplayed', 'Link']) expect(document.components.headers[name].schema.type).toBe('string');
    const trace = { $ref: '#/components/parameters/OpenFattureTrace' };
    expect(document.components.parameters.OpenFattureTrace).toMatchObject({ in: 'header', name: 'OpenFatture-Trace', required: false, schema: { enum: ['record'] } });
    expect(document.paths['/v1/me'].get.parameters).toContainEqual(trace);
    expect(document.paths['/v1/meta/rules'].get.parameters).not.toContainEqual(trace);
    for (const path of ['/v1/request_logs', '/v1/request_logs/{id}']) {
      const read = document.paths[path].get;
      expect(read.security).toEqual([{ session: [] }]);
      expect(read.parameters).not.toContainEqual(trace);
      for (const name of ['OpenFatture-Company', 'OpenFatture-Mode']) {
        expect(read.parameters).toContainEqual(expect.objectContaining({ name, required: true }));
      }
    }
    expect(document.paths['/v1/me'].get.security).toEqual([{ session: [] }, { api_key: [] }, { api_key_basic: [] }]);
    expect(Object.keys(document.components.securitySchemes).sort()).toEqual(['api_key', 'api_key_basic', 'session', 'session_cookie']);
    expect(document.components.securitySchemes.session_cookie).toMatchObject({ type: 'apiKey', in: 'cookie', name: '__Host-of_rt' });
    expect(document.paths['/v1/meta/rules'].get.security).toEqual([]);
    expect(document.paths['/v1/meta/sandbox'].get.security).toEqual([]);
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
    expect(Object.keys(document.components.schemas).sort()).toEqual([
      'AccessEventList', 'AccessReport', 'ApiKey', 'ApiKeyCreateRequest', 'ApiKeyIssued', 'ApiKeyList', 'ApiKeyRollRequest', 'AppInstallation', 'AppInstallationList', 'AppInstallationRequest', 'ArtifactLink', 'CodeList', 'CollectionHold', 'CollectionHoldRequest',
      'Communication', 'CommunicationDraft', 'CommunicationList', 'CommunicationObservationRequest', 'CommunicationPrepareRequest', 'CommunicationPreview', 'CommunicationPreviewRequest', 'Company', 'CompanyCreateRequest', 'CompanyList', 'CompanyMember', 'CompanyMemberList', 'CompanyPatchRequest', 'ConsentRequest', 'ConsentStatus', 'CreateNumberingSeriesRequest', 'Customer', 'CustomerCreateRequest', 'CustomerList', 'CustomerNotice', 'CustomerNoticeList', 'CustomerNoticeRequest', 'CustomerPatchRequest', 'DeletedObject',
      'DeliveryBilling', 'DeliveryBillingList', 'DeliveryBillingPreview', 'DeliveryBillingPreviewRequest', 'DeliveryBillingRequest',
      'DeliveryNote', 'DeliveryNoteCancellationRequest', 'DeliveryNoteCreateRequest', 'DeliveryNoteDispatchRequest', 'DeliveryNoteIssueRequest', 'DeliveryNoteList', 'DeliveryNotePdfLink', 'DeliveryNoteRevisionRequest',
      'Event', 'EventList',
      'FatturapaIssue', 'FatturapaRender', 'FatturapaRenderRequest', 'FatturapaValidateRequest', 'FatturapaValidation', 'FiscalProfile', 'FiscalProfilePatchRequest',
      'ForeignPurchase', 'ForeignPurchaseCreateRequest', 'ForeignPurchaseList', 'ForeignPurchasePreview', 'ForeignPurchasePreviewRequest',
      'HistoricalCreditBasis', 'HistoricalCreditRequest', 'HistoricalCreditReview', 'HistoricalCreditReviewList', 'HistoricalCreditReviewRequest',
      'HistoryExport', 'HistoryExportRequest', 'HistoryManifest',
      'InvitationCreated', 'InvitationInbox', 'InviteMemberRequest', 'Invoice', 'InvoiceAdjustmentRequest', 'InvoiceCreateRequest', 'InvoiceDefaultApplied', 'InvoiceFinalizeRequest', 'InvoiceImport', 'InvoiceImportFile', 'InvoiceImportList', 'InvoiceImportRequest', 'InvoiceLine', 'InvoiceList', 'InvoiceListItem', 'InvoiceParty', 'InvoicePatchRequest', 'InvoicePdfLink', 'InvoicePreview', 'InvoicePreviewRequest', 'InvoiceReopenRequest', 'InvoiceSdi', 'InvoiceSendRequest', 'InvoiceSendResult', 'InvoiceSubmissionFile', 'InvoiceSubmissionPreview', 'InvoiceSubmissionPreviewRequest',
      'InvoiceSubmissionSimulation', 'InvoiceSubmissionSimulationList', 'InvoiceSubmissionSimulationRequest', 'InvoiceSummary', 'InvoiceValidation', 'InvoiceWarning',
      'LiveWorkspace', 'Me', 'NumberingOpening', 'NumberingOpeningApprovalRequest', 'NumberingOpeningList', 'NumberingOpeningRequest',
      'NumberingSeries', 'NumberingSeriesList', 'OpenItem', 'OpenItemList', 'Payment', 'PaymentList', 'PaymentReconciliation', 'PaymentReconciliationList', 'PaymentRequest', 'PeriodExport', 'PeriodExportFile', 'PeriodExportList', 'PeriodExportRequest', 'PrepareVatReviewRequest',
      'Preservation', 'PreservationItem', 'PreservationObservationRequest', 'PreservationPolicyRequest', 'PreservationRecord', 'PreservationRecordList',
      'Problem', 'Product', 'ProductCreateRequest', 'ProductList',
      'ProductPatchRequest', 'Purchase', 'PurchaseClassification', 'PurchaseClassificationList', 'PurchaseClassificationRequest', 'PurchaseInboxPage', 'PurchaseInboxSummary', 'PurchaseList', 'PurchaseReview', 'PurchaseReviewList', 'PurchaseReviewRequest',
      'Quote', 'QuoteCreateRequest', 'QuoteDecisionRequest', 'QuoteDraftRequest', 'QuoteList', 'QuotePdfLink',
      'ReceivedFile', 'ReceivedInvoice', 'ReceivedInvoiceDetail', 'ReceivedInvoiceList', 'ReceivedSimulation', 'ReceivedSimulationList', 'ReceivedSimulationRequest',
      'ReceivingRegistration', 'ReceivingRegistrationList', 'ReceivingRegistrationRequest', 'ReceivingRoute',
      'RecurringInvoice', 'RecurringInvoiceAutomation', 'RecurringInvoiceAutomationRequest', 'RecurringInvoiceChangeRequest', 'RecurringInvoiceCreateRequest', 'RecurringInvoiceDraftRequest', 'RecurringInvoiceList', 'RecurringInvoicePreview', 'RecurringInvoicePreviewRequest',
      'RequestLog', 'RequestLogList',
      'RulePack', 'RulePackList', 'SandboxReference', 'SdiArtifactLink', 'SdiError', 'SdiNotificationRequest', 'SdiNotificationResult', 'SearchPurchaseInboxRequest', 'SelfInvoice', 'SelfInvoiceList', 'SelfInvoiceSimulation', 'SelfInvoiceSimulationHistory', 'SelfInvoiceSimulationRequest', 'Session', 'StatementAdjustment', 'StatementAdjustmentList', 'StatementAdjustmentRequest', 'StatementExport', 'StatementExportFile', 'StatementExportList', 'StatementExportRequest', 'StatementMovement', 'StatementMovementList', 'StatementMovementRequest', 'TeamInvitation', 'TeamInvitationList', 'Transmission', 'TransmissionException', 'TransmissionExceptionAcknowledgeRequest', 'TransmissionExceptionList', 'TransmissionExceptionSummary', 'TransmissionList', 'UpdateMemberRequest', 'UpdateVatReviewRequest', 'UsageList', 'UsageSummary', 'VatLookup', 'VatLookupRequest', 'VatReview', 'VatReviewUpload',
      'WebhookDelivery', 'WebhookDeliveryList', 'WebhookEndpoint', 'WebhookEndpointCreateRequest', 'WebhookEndpointList',
      'WebhookEndpointPatchRequest', 'WebhookNotification', 'WebhookNotificationRequest', 'WebhookSigningKey',
    ]);
    // Invoice writes: If-Match in, ETag out (PR-31).
    expect(document.paths['/v1/invoices/{id}'].patch.parameters).toContainEqual({ $ref: '#/components/parameters/IfMatch' });
    expect(Object.keys(document.paths['/v1/invoices/{id}'].patch.responses['200'].headers)).toContain('ETag');
    // The lifecycle (PR-31b): If-Match on every action; the XML is a 302 to a download link, or the file, with OpenFatture-Artifact.
    for (const action of ['finalize', 'reopen', 'void']) expect(document.paths[`/v1/invoices/{id}/${action}`].post.parameters).toContainEqual({ $ref: '#/components/parameters/IfMatch' });
    // Reopen takes an optional body: the reason a live file handed out may change (SdI rejected it).
    expect(document.paths['/v1/invoices/{id}/reopen'].post.requestBody).toEqual({ required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/InvoiceReopenRequest' } } } });
    const xml = document.paths['/v1/invoices/{id}/xml'].get.responses;
    expect(Object.keys(xml['302'].headers)).toEqual(expect.arrayContaining(['Location', 'OpenFatture-Artifact']));
    // `redirect=false`: the link as JSON, for a browser app; without object storage, the file itself.
    expect(Object.keys(xml['200'].content).sort()).toEqual(['application/json', 'application/xml']);
    expect(xml['200'].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/ArtifactLink' });
    expect(document.paths['/v1/invoices/{id}/xml'].get.parameters).toContainEqual(expect.objectContaining({ in: 'query', name: 'redirect', schema: expect.objectContaining({ enum: ['true', 'false'] }) }));
    expect(document.components.headers.OpenFattureArtifact.schema.enum).toEqual(['canonical', 'prepared', 'fiscal_original', 'pdf', 'proforma', 'quote', 'delivery_note']);
    const delivery = document.paths['/v1/delivery_notes/{id}/pdf'].get;
    expect(delivery.responses['200'].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/DeliveryNotePdfLink' });
    expect(delivery.responses['200'].content['application/pdf'].schema.format).toBe('binary');
    expect(delivery.responses['302'].headers.Location).toEqual({ $ref: '#/components/headers/Location' });
    const offer = document.paths['/v1/quotes/{id}/pdf'].get;
    expect(offer.responses['200'].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/QuotePdfLink' });
    expect(offer.responses['200'].content['application/pdf'].schema.format).toBe('binary');
    expect(offer.responses['302'].headers.Location).toEqual({ $ref: '#/components/headers/Location' });
    for (const suffix of ['pdf', 'proforma.pdf']) {
      const copy = document.paths['/v1/invoices/{id}/' + suffix].get;
      expect(copy.parameters).toContainEqual({ $ref: '#/components/parameters/IfMatch' });
      expect(copy.parameters).toContainEqual(expect.objectContaining({ in: 'query', name: 'redirect' }));
      expect(Object.keys(copy.responses['302'].headers)).toEqual(expect.arrayContaining(['Location', 'OpenFatture-Artifact']));
      expect(copy.responses['200'].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/InvoicePdfLink' });
      expect(copy.responses['200'].content['application/pdf'].schema.format).toBe('binary');
      expect(copy.responses['200'].headers['Content-Language']).toBeDefined();
    }
    for (const resource of ['/v1/company/vat_review', '/v1/company/vat_review/uploads']) {
      for (const operation of Object.values<any>(document.paths[resource])) expect(operation.security).toEqual([{ session: [] }]);
    }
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
