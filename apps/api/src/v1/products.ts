import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { when } from '@openfatture/storage';
import { entityOf, keys, listQuerySchema, PRODUCT_ID, productFields, productItem, productListQuery, productRecordSchema, type EventInput, type ProductRecord, type TenantScope } from '../repo/index.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { canonical, mergePatch, withRetries } from './companies.js';
import { ulid } from './context.js';
import { defined, deletedSchema, type CatalogueOptions } from './customers.js';
import { ProblemError } from './errors/problem.js';
import { validationProblem } from './index.js';
import { json, problemResponses } from './schemas.js';

/**
 * Products (plan §2.1.6, PR-28): a catalogue of line defaults (name, unit price with up to 8 decimals, unit, VAT or
 * Natura, article code), checked as invoice lines check them. A convenience only: an invoice copies what it takes, so
 * a change never reaches an issued invoice. Each write commits with its `product.*` event.
 */
const timestamp = z.iso.datetime();
const PRODUCT_EXAMPLE = { object: 'product', id: 'prd_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: false, name: 'Consulenza informatica (ora)', unit_price: '60.00', unit: 'ora', created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z' };
const fields = z.strictObject(productFields);
export const productRequestSchema = fields.meta({ id: 'ProductCreateRequest', description: 'A product: the defaults a draft line takes from it. Omit `vat` to let the line take the regime\'s or the profile\'s default.', examples: [{ name: 'Consulenza informatica (ora)', unit_price: '60.00', unit: 'ora' }] });
const productSchema = fields.safeExtend({ object: z.literal('product'), id: z.string().regex(PRODUCT_ID).describe('The product ID (`prd_…`).'), livemode: z.boolean(), created: timestamp, updated: timestamp })
  .meta({ id: 'Product', description: 'A product of one mode.', examples: [PRODUCT_EXAMPLE] });
const productListSchema = z.object({ object: z.literal('list'), data: z.array(productSchema), has_more: z.boolean(), next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.') })
  .meta({ id: 'ProductList', description: 'One page of products, oldest first.', examples: [{ object: 'list', data: [PRODUCT_EXAMPLE], has_more: false, next_cursor: null }] });
const patchSchema = z.record(z.string(), z.unknown()).meta({ id: 'ProductPatchRequest', description: 'A JSON Merge Patch (RFC 7396) of the product; `null` removes an optional member. The read-only members (`object`, `id`, `livemode`, `created`, `updated`) are ignored.', examples: [{ unit_price: '65.00' }] });
const READ_ONLY = ['object', 'id', 'livemode', 'created', 'updated'];

const present = ({ version: _version, ...record }: ProductRecord) => record;

export function productRoutes(app: FastifyInstance, options: CatalogueOptions) {
  const { storage, now } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
  const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
  const idParams = z.object({ id: z.string().describe('The product ID (`prd_…`).') });
  const authorized = async (request: FastifyRequest, action: 'products.read' | 'products.write') => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, action);
    return access;
  };
  const read = async (scope: TenantScope, id: string) => {
    const item = await repository.entity(scope, 'PRD', id);
    if (!item) throw new ProblemError('resource_not_found');
    return entityOf(productRecordSchema, item);
  };
  /** A create (`before` absent), an update or a delete (`after` absent) with its event, on the version read. */
  async function commit(access: CompanyAccess, before: ProductRecord | undefined, after: ProductRecord | undefined) {
    const record = (after ?? before)!;
    const unit = repository.unitOfWork(access.scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    const version = { when: before ? when.eq('version', before.version) : when.itemAbsent, label: 'version' };
    if (after) unit.put(productItem(access.scope, after), version);
    else unit.delete(keys.entity(access.scope, 'PRD', record.id), version);
    const [type, action] = !before ? ['product.created', 'product.create'] as const : after ? ['product.updated', 'product.update'] as const : ['product.deleted', 'product.delete'] as const;
    await unit.commit({ event: { type, object: present(record) as unknown as EventInput['object'] }, audit: { action, target: record.id } });
  }

  api.post('/products', {
    schema: {
      operationId: 'createProduct', summary: 'Create a product', tags: ['Products'], 'x-i18n': { it: { summary: 'Crea un prodotto' } },
      description: 'Adds a product to the catalogue of the mode of the credential. Owners, admins, members and approvers, or keys with `products:write`.',
      security, 'x-openfatture-scopes': ['products:write'], 'x-openfatture-response-headers': { 201: ['Location'] }, headers, body: productRequestSchema,
      response: { 201: json('The product.', productSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'products.write');
    const stamp = now();
    const record = productRecordSchema.parse({ object: 'product', id: `prd_${ulid(stamp.getTime())}`, livemode: access.mode === 'live', ...defined(request.body), created: stamp.toISOString(), updated: stamp.toISOString(), version: 1 });
    await commit(access, undefined, record);
    return reply.code(201).header('Location', `/v1/products/${record.id}`).send(present(record));
  });

  api.get('/products', {
    schema: {
      operationId: 'listProducts', summary: 'List products', tags: ['Products'], 'x-i18n': { it: { summary: 'Elenca i prodotti' } },
      description: 'The products of the mode, oldest first (by ID, whose ULID starts with the creation time). Keys with `products:read` or `products:write`.',
      security, 'x-openfatture-scopes': ['products:read'], 'x-openfatture-default-sort': 'created asc', 'x-openfatture-response-headers': { 200: ['Link'] }, headers, querystring: listQuerySchema,
      response: { 200: json('A page of products.', productListSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'products.read');
    const { limit, cursor } = request.query;
    const page = await repository.list(await storage.cursors(), { binding: { list: 'products', scope: access.scope, filters: {} }, query: productListQuery(access.scope), limit, ...(cursor !== undefined ? { cursor } : {}) });
    if (page.next_cursor) reply.header('Link', `</v1/products?${new URLSearchParams({ limit: String(limit), cursor: page.next_cursor })}>; rel="next"`);
    return { object: 'list' as const, data: page.items.map(item => present(entityOf(productRecordSchema, item))), has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.get('/products/:id', {
    schema: {
      operationId: 'retrieveProduct', summary: 'Retrieve a product', tags: ['Products'], 'x-i18n': { it: { summary: 'Recupera un prodotto' } },
      description: 'A product of the mode of the credential. Keys with `products:read` or `products:write`.',
      security, 'x-openfatture-scopes': ['products:read'], headers, params: idParams,
      response: { 200: json('The product.', productSchema), ...problemResponses },
    },
  }, async request => present(await read((await authorized(request, 'products.read')).scope, request.params.id)));

  api.patch('/products/:id', {
    schema: {
      operationId: 'updateProduct', summary: 'Update a product', tags: ['Products'], 'x-i18n': { it: { summary: 'Modifica un prodotto' } },
      description: 'Changes a product with a JSON Merge Patch. Invoices keep the lines they were given.',
      security, 'x-openfatture-scopes': ['products:write'], 'x-openfatture-merge-patch': true, headers, params: idParams, body: patchSchema,
      response: { 200: json('The product.', productSchema), ...problemResponses },
    },
  }, async request => {
    const access = await authorized(request, 'products.write');
    const body = Object.fromEntries(Object.entries(request.body).filter(([name]) => !READ_ONLY.includes(name)));
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      const { object: _o, id: _i, livemode: _l, created: _c, updated: _u, version: _v, ...input } = current;
      const merged = mergePatch(input, body);
      const parsed = fields.safeParse(merged);
      if (!parsed.success) throw validationProblem(parsed.error, request.locale!, merged);
      if (canonical(parsed.data) === canonical(input)) return present(current);
      const record = productRecordSchema.parse({ object: 'product', id: current.id, livemode: current.livemode, ...defined(parsed.data), created: current.created, updated: now().toISOString(), version: current.version + 1 });
      await commit(access, current, record);
      return present(record);
    });
  });

  api.delete('/products/:id', {
    schema: {
      operationId: 'deleteProduct', summary: 'Delete a product', tags: ['Products'], 'x-i18n': { it: { summary: 'Elimina un prodotto' } },
      description: 'Removes a product from the catalogue. Invoices keep the lines they were given.',
      security, 'x-openfatture-scopes': ['products:write'], headers, params: idParams,
      response: { 200: json('The deleted product.', deletedSchema), ...problemResponses },
    },
  }, async request => {
    const access = await authorized(request, 'products.write');
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      await commit(access, current, undefined);
      return { object: 'product', id: current.id, livemode: current.livemode, deleted: true as const };
    });
  });
}
