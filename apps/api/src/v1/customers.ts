import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  courtesyCopyEnabled, createSyntheticIdentifiers, foreignBusinessSchema, foreignIndividualSchema, isWithholdingAgent, itBusinessSchema, itEntitySchema, itIndividualSchema,
  publicAdministrationSchema, sanitizeParty, type Party,
} from '@openfatture/domain';
import { when } from '@openfatture/storage';
import {
  clientReferenceSchema, CUSTOMER_ID, customerIndexOps, customerItem, customerListQuery, customerRecordSchema, customerReferenceKey, customerVatQuery, entityOf, keys, listQuerySchema,
  nameKey, UnitOfWorkConflict, vatEntryOf, type CustomerRecord, type EventInput, type Storage, type TenantScope,
} from '../repo/index.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { canonical, mergePatch, withRetries } from './companies.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { itemDetail, ProblemError } from './errors/problem.js';
import { validationProblem } from './index.js';
import { json, problemResponses } from './schemas.js';

/**
 * Customers (plan §2.1.4 "Customers", §2.1.6, §3.3 `Party`, §4.5 AP7–AP9; PR-28): CRUD on the mode partition, the
 * domain's party types and checks (PR-08), a unique `client_reference_id` (`UNQ#` guard, `409`), a non-unique VAT index
 * (`XCV#`, `duplicate_vat` warning) and the name-ordered list of GSI1 with a `q` prefix. Each write commits with its
 * `customer.*` event (§4.4).
 */
export interface CatalogueOptions { storage: Storage; now: () => Date }

const timestamp = z.iso.datetime();
const IDS = createSyntheticIdentifiers(2828);
/** The examples' fictional customer: a synthetic, checksum-valid partita IVA (never assigned) and a fictional address. */
const PARTY_EXAMPLE = { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: IDS.partitaIva(), address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI', country: 'IT' }, delivery: { recipient_code: 'RC00000' } } as const;
const CUSTOMER_EXAMPLE = {
  object: 'customer', id: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCE', livemode: false, ...PARTY_EXAMPLE, courtesy_copy: false, is_withholding_agent: true,
  client_reference_id: 'crm-0042', created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z',
};

const reference = { client_reference_id: clientReferenceSchema.optional() };
export const customerRequestSchema = z.discriminatedUnion('type', [
  itBusinessSchema.safeExtend(reference), itEntitySchema.safeExtend(reference), itIndividualSchema.safeExtend(reference),
  foreignBusinessSchema.safeExtend(reference), foreignIndividualSchema.safeExtend(reference), publicAdministrationSchema.safeExtend(reference),
]).meta({
  id: 'CustomerCreateRequest',
  description: 'A customer: a party of one `type` (plan §3.3) with the checks of its FatturaPA fields, and an optional `client_reference_id`. `it_business`: P.IVA, and a recipient code, a PEC or neither (`0000000`); `it_entity` (condominium, association: a codice fiscale, no P.IVA); `it_individual` (codice fiscale); `foreign_business` and `foreign_individual` (country other than IT; a foreign consumer\'s `tax_id` is optional); `public_administration` (IPA office code; sending to PA is disabled in v1). `is_withholding_agent` defaults by type (businesses, entities and PA withhold on professional fees) and `courtesy_copy` to true when SdI has no channel to the customer.',
  examples: [{ ...PARTY_EXAMPLE, client_reference_id: 'crm-0042' }, { type: 'it_entity', name: 'Condominio Via Esempio 7', tax_code: IDS.partitaIva(), address: { street: 'Via Esempio', street_number: '7', postal_code: '00100', city: 'Roma', province: 'RM' }, delivery: { none: true } }],
});

/** An advisory, shaped like the warnings of `/v1/fatturapa/render`: `code`, `pointer`, localised `message`, `fatturapa_path`. */
const warningSchema = z.object({
  code: z.string().describe('`duplicate_vat`: another customer has this VAT number (both are kept); `text_sanitized`: the FatturaPA file carries the text with only the characters it allows (each change in `changes`).'),
  pointer: z.string().describe('JSON Pointer of the customer member the warning is about.'),
  message: z.string().describe('The advisory, in the language of `Accept-Language`.'),
  fatturapa_path: z.string().optional().describe('For `text_sanitized`: the element of the FatturaPA file that carries the text.'),
  customers: z.array(z.string().regex(CUSTOMER_ID)).optional().describe('For `duplicate_vat`: the other customers with the VAT number (at most 10).'),
});
/** A sanitiser change, shaped like the `changes` of `/v1/fatturapa/render`, with its place in the text. */
const changeSchema = z.object({
  pointer: z.string().describe('JSON Pointer of the customer member.'), fatturapa_path: z.string().describe('The element of the FatturaPA file that carries it.'),
  index: z.int().nonnegative().describe('Where `original` starts in the member\'s stored text (UTF-16 code units). To preview the FatturaPA text, apply the changes of a member from the last `index` to the first.'),
  original: z.string().describe('The characters as stored.'), replacement: z.string().describe('What the FatturaPA file carries instead (empty when removed).'),
  reason: z.string().describe('Why, such as `normalized`, `typography`, `currency`, `space`, `whitespace`, `control`, `diacritic`, `compatibility`, `emoji`, `invisible`, `unmappable` or `truncated`; accept values not listed here.'),
});
const output = {
  object: z.literal('customer'), id: z.string().regex(CUSTOMER_ID).describe('The customer ID (`cus_…`).'), livemode: z.boolean(),
  client_reference_id: z.string().nullable().describe('Your own ID for the customer; null when none.'), created: timestamp, updated: timestamp,
  warnings: z.array(warningSchema).optional().describe('Advisories of a create or an update (localised); absent on reads.'),
  changes: z.array(changeSchema).optional().describe('What the sanitiser changes in the FatturaPA file (`’` to `\'`, `€` to `EUR`); on a create or an update only. The customer keeps the text as sent.'),
};
/** The flags a response always shows in effect (§3.4): withholding for businesses, entities and PA; a courtesy copy except for PA. */
const withholding = { is_withholding_agent: z.boolean().describe('In effect: the value set, else the default of the type (true).') };
const courtesy = { courtesy_copy: z.boolean().describe('In effect: the value set, else true when SdI has no channel to the customer.') };
export const customerSchema = z.discriminatedUnion('type', [
  itBusinessSchema.safeExtend({ ...output, ...withholding, ...courtesy }), itEntitySchema.safeExtend({ ...output, ...withholding, ...courtesy }),
  itIndividualSchema.safeExtend({ ...output, ...courtesy }), foreignBusinessSchema.safeExtend({ ...output, ...courtesy }),
  foreignIndividualSchema.safeExtend({ ...output, ...courtesy }), publicAdministrationSchema.safeExtend({ ...output, ...withholding }),
]).meta({ id: 'Customer', description: 'A customer of one mode. `is_withholding_agent` and `courtesy_copy` show the value in effect: the one sent, else the default of the type; `null` in a PATCH restores the default.', examples: [CUSTOMER_EXAMPLE, {
  ...CUSTOMER_EXAMPLE, name: 'Cliente Sintetico S.r.l. – sede di Roma', client_reference_id: null,
  warnings: [
    { code: 'duplicate_vat', pointer: '/vat_number', message: 'Another customer has this VAT number. Both are kept: for example two offices of one business, with their own recipient codes.', customers: ['cus_01JF9B6Z3V8Q4W2N7R5T0YXKCF'] },
    { code: 'text_sanitized', pointer: '/name', message: 'The FatturaPA file carries this text with only the characters it allows: see `changes`.', fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione' },
  ],
  changes: [{ pointer: '/name', fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione', index: 25, original: '–', replacement: '-', reason: 'typography' }],
}] });
type CustomerResponse = z.output<typeof customerSchema>;
const customerListSchema = z.object({ object: z.literal('list'), data: z.array(customerSchema), has_more: z.boolean(), next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.') })
  .meta({ id: 'CustomerList', description: 'One page of customers, by name.', examples: [{ object: 'list', data: [CUSTOMER_EXAMPLE], has_more: false, next_cursor: null }] });
const patchSchema = z.record(z.string(), z.unknown()).meta({
  id: 'CustomerPatchRequest',
  description: 'A JSON Merge Patch (RFC 7396) of the customer: members replace, `null` removes (restoring a default, or releasing `client_reference_id`), objects merge. The result must be a valid customer; a `type` change sends `null` for the members the new type does not have. The read-only members (`object`, `id`, `livemode`, `created`, `updated`, `warnings`, `changes`) are ignored, so the representation can be sent back; `object: "customer"` marks the body as that representation, in which a `courtesy_copy` or `is_withholding_agent` still showing its current value is no change.',
  examples: [{ delivery: { recipient_code: null, pec: 'fatture@pec.example.com' } }, { is_withholding_agent: false }],
});
export const deletedSchema = z.object({ object: z.string(), id: z.string().regex(/^[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}$/), livemode: z.boolean(), deleted: z.literal(true) })
  .meta({ id: 'DeletedObject', description: 'The object that was deleted.', examples: [{ object: 'customer', id: CUSTOMER_EXAMPLE.id, livemode: false, deleted: true }] });
const READ_ONLY = ['object', 'id', 'livemode', 'created', 'updated', 'warnings', 'changes'];
/** The flags a response shows in effect (§3.4 defaults by type). */
const FLAGS = ['is_withholding_agent', 'courtesy_copy'];
/** The members whose value is defined: a stored item never carries an `undefined` attribute. */
export const defined = <T extends Record<string, unknown>>(value: T) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;

/** The types that withhold on professional fees by default (§3.4), and so show `is_withholding_agent`. */
const WITHHOLDING_TYPES: readonly string[] = ['it_business', 'it_entity', 'public_administration'];
/** The flags of a party in effect (§3.4 defaults by type), for the types that show them. */
function flagsOf(party: Party): Record<string, boolean> {
  const withholds = WITHHOLDING_TYPES.includes(party.type);
  return { ...(withholds ? { is_withholding_agent: isWithholdingAgent(party) } : {}), ...(party.type !== 'public_administration' ? { courtesy_copy: courtesyCopyEnabled(party) } : {}) };
}
type Advisories = { warnings: z.output<typeof warningSchema>[]; changes: z.output<typeof changeSchema>[] };
/** The customer as the API shows it: the party with its flags in effect, and a write's advisories. */
function present(record: CustomerRecord, advisories?: Advisories): CustomerResponse {
  return {
    object: 'customer', id: record.id, livemode: record.livemode, ...record.party, ...flagsOf(record.party),
    client_reference_id: record.client_reference_id ?? null, created: record.created, updated: record.updated, ...advisories,
  } as CustomerResponse;
}

const DUPLICATE_VAT: Record<Locale, string> = {
  en: 'Another customer has this VAT number. Both are kept: for example two offices of one business, with their own recipient codes.',
  it: 'Un altro cliente ha questa partita IVA. Restano entrambi: per esempio due sedi della stessa impresa, con codici destinatario diversi.',
};
const SANITIZED: Record<Locale, string> = {
  en: 'The FatturaPA file carries this text with only the characters it allows: see `changes`.',
  it: 'Il file FatturaPA riporta questo testo solo con i caratteri ammessi: vedi `changes`.',
};
/** The element of the FatturaPA file that carries each text member of a customer (CessionarioCommittente). */
const CUSTOMER_PATH = '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente';
const FATTURAPA_PATHS: Readonly<Record<string, string>> = {
  '/name': `${CUSTOMER_PATH}/DatiAnagrafici/Anagrafica/Denominazione`, '/first_name': `${CUSTOMER_PATH}/DatiAnagrafici/Anagrafica/Nome`,
  '/last_name': `${CUSTOMER_PATH}/DatiAnagrafici/Anagrafica/Cognome`, '/address/street': `${CUSTOMER_PATH}/Sede/Indirizzo`,
  '/address/street_number': `${CUSTOMER_PATH}/Sede/NumeroCivico`, '/address/city': `${CUSTOMER_PATH}/Sede/Comune`,
};

export function catalogueRoutes(app: FastifyInstance, options: CatalogueOptions) {
  const { storage, now } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
  const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
  const idParams = z.object({ id: z.string().describe('The customer ID (`cus_…`).') });

  const read = async (scope: TenantScope, id: string) => {
    const item = await repository.entity(scope, 'CUS', id);
    if (!item) throw new ProblemError('resource_not_found');
    return entityOf(customerRecordSchema, item);
  };
  /** Advisories (§2.1.6): other customers with the VAT number, and what the FatturaPA file makes of the text. */
  async function advisoriesOf(scope: TenantScope, record: CustomerRecord, locale: Locale): Promise<Advisories> {
    const warnings: Advisories['warnings'] = [];
    const vat = vatEntryOf(record.id, record.party);
    if (vat) {
      const page = await repository.list(await storage.cursors(), { binding: { list: 'customer_vat', scope, filters: {} }, query: customerVatQuery(scope, vat.country, vat.vat), limit: 11 });
      const others = page.items.map(item => String(item.customer)).filter(id => id !== record.id).slice(0, 10);
      if (others.length) warnings.push({ code: 'duplicate_vat', pointer: record.party.type === 'it_business' ? '/vat_number' : '/tax_id', message: DUPLICATE_VAT[locale], customers: others });
    }
    const changes = sanitizeParty(record.party).changes.map(change => ({ pointer: change.pointer, fatturapa_path: FATTURAPA_PATHS[change.pointer] ?? CUSTOMER_PATH, index: change.index, original: change.original, replacement: change.replacement, reason: change.reason }));
    for (const pointer of new Set(changes.map(change => change.pointer))) warnings.push({ code: 'text_sanitized', pointer, message: SANITIZED[locale], fatturapa_path: FATTURAPA_PATHS[pointer] ?? CUSTOMER_PATH });
    return { warnings, changes };
  }

  /** Commits a create (`before` absent), an update or a delete (`after` absent) with its guard, index moves and event. */
  async function commit(access: CompanyAccess, locale: Locale, before: CustomerRecord | undefined, after: CustomerRecord | undefined) {
    const scope = access.scope;
    const record = (after ?? before)!;
    const unit = repository.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    const version = { when: before ? when.eq('version', before.version) : when.itemAbsent, label: 'version' };
    if (after) unit.put(customerItem(scope, after), version);
    else unit.delete(keys.entity(scope, 'CUS', record.id), version);
    // The old reference's guard, read when it is released: one another customer holds after a repair is left alone.
    const released = before?.client_reference_id !== undefined && before.client_reference_id !== after?.client_reference_id;
    const oldGuard = released ? await repository.read(scope, customerReferenceKey(scope, before.client_reference_id!)) : undefined;
    const { claim, others } = customerIndexOps(scope, before, after, oldGuard?.owner);
    if (claim) unit.include(claim, 'client_reference_id');
    if (others.length) unit.include(others, 'index');
    const [type, action] = !before ? ['customer.created', 'customer.create'] as const : after ? ['customer.updated', 'customer.update'] as const : ['customer.deleted', 'customer.delete'] as const;
    try {
      await unit.commit({ event: { type, object: present(record) as unknown as EventInput['object'] }, audit: { action, target: record.id, details: { type: record.party.type } } });
    } catch (error) {
      // A held reference is a 409 at the member; a guard or an index moved by a concurrent request, a retryable conflict.
      // A failed version check comes first: the retry reads the customer again.
      if (error instanceof UnitOfWorkConflict && !error.labels.includes('version')) {
        if (!error.labels.includes('client_reference_id')) throw new ProblemError('concurrent_modification');
        throw new ProblemError('duplicate_client_reference', { errors: [{ pointer: '/client_reference_id', code: 'duplicate_client_reference', detail: itemDetail('duplicate_client_reference', locale) }] });
      }
      throw error;
    }
  }
  const authorized = async (request: FastifyRequest, action: 'customers.read' | 'customers.write') => {
    const resolved = await companyAccess(request, repository);
    requirePermission(resolved.subject, action);
    return resolved;
  };

  api.post('/customers', {
    schema: {
      operationId: 'createCustomer', summary: 'Create a customer', tags: ['Customers'], 'x-i18n': { it: { summary: 'Crea un cliente' } },
      description: 'Creates a customer in the mode of the credential. A `client_reference_id` already used by another customer of this company and mode is `409 duplicate_client_reference`; a VAT number another customer has is accepted, with a `duplicate_vat` warning. Owners, admins, members and approvers, or keys with `customers:write`.',
      security, 'x-openfatture-scopes': ['customers:write'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 201: ['Location'] }, headers, body: customerRequestSchema,
      response: { 201: json('The customer, with its warnings and changes.', customerSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const resolved = await authorized(request, 'customers.write');
    const { client_reference_id, ...party } = request.body;
    const stamp = now();
    const record = customerRecordSchema.parse({ object: 'customer', id: `cus_${ulid(stamp.getTime())}`, livemode: resolved.mode === 'live', party, ...defined({ client_reference_id }), created: stamp.toISOString(), updated: stamp.toISOString(), version: 1 });
    const advisories = await advisoriesOf(resolved.scope, record, request.locale!);
    await commit(resolved, request.locale!, undefined, record);
    return reply.code(201).header('Location', `/v1/customers/${record.id}`).header('Content-Language', request.locale!).send(present(record, advisories));
  });

  api.get('/customers', {
    schema: {
      operationId: 'listCustomers', summary: 'List customers', tags: ['Customers'], 'x-i18n': { it: { summary: 'Elenca i clienti' } },
      description: 'The customers of the mode, by name (a person by last name). `q` is a prefix of the name, matched on letters and digits regardless of case and accents; `client_reference_id` finds the one customer that has it. Lists are eventually consistent: a customer created a moment ago may be missing for a second. Keys with `customers:read` or `customers:write`.',
      security, 'x-openfatture-scopes': ['customers:read'], 'x-openfatture-default-sort': 'name asc', 'x-openfatture-response-headers': { 200: ['Link'] }, headers,
      querystring: listQuerySchema.extend({
        q: z.string().max(200).optional().describe('A prefix of the name, matched on its letters and digits regardless of case and accents: `ross` finds Rossi Mario and Rossetti S.r.l., `rossi m` Rossi Mario. An empty or blank `q` is no filter; a `q` with only punctuation finds nothing.'),
        client_reference_id: clientReferenceSchema.optional().describe('Your own ID: the list holds the customer that has it, or nothing. Not with `q` or `cursor`.'),
      }),
      response: { 200: json('A page of customers.', customerListSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const resolved = await authorized(request, 'customers.read');
    const { limit, cursor, client_reference_id } = request.query;
    // An empty `q` (a cleared search box) is no filter.
    const q = request.query.q?.trim() ? request.query.q : undefined;
    if (client_reference_id !== undefined) {
      if (q !== undefined || cursor !== undefined) throw new ProblemError('invalid_request', { errors: [{ parameter: 'client_reference_id', code: 'exclusive', detail: request.locale === 'it' ? 'Non insieme a `q` o `cursor`.' : 'Not with `q` or `cursor`.' }] });
      const guard = await repository.read(resolved.scope, customerReferenceKey(resolved.scope, client_reference_id));
      const item = typeof guard?.owner === 'string' ? await repository.entity(resolved.scope, 'CUS', guard.owner) : undefined;
      return { object: 'list' as const, data: item ? [present(entityOf(customerRecordSchema, item))] : [], has_more: false, next_cursor: null };
    }
    const prefix = q === undefined ? '' : nameKey(q);
    // A `q` with no letter or digit matches no name (rather than every one).
    if (q !== undefined && !prefix) return { object: 'list' as const, data: [], has_more: false, next_cursor: null };
    const page = await repository.list(await storage.cursors(), { binding: { list: 'customers', scope: resolved.scope, filters: { q: prefix || undefined } }, query: customerListQuery(resolved.scope, prefix), limit, ...(cursor !== undefined ? { cursor } : {}) });
    if (page.next_cursor) reply.header('Link', `</v1/customers?${new URLSearchParams({ limit: String(limit), cursor: page.next_cursor, ...(q !== undefined ? { q } : {}) })}>; rel="next"`);
    return { object: 'list' as const, data: page.items.map(item => present(entityOf(customerRecordSchema, item))), has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.get('/customers/:id', {
    schema: {
      operationId: 'retrieveCustomer', summary: 'Retrieve a customer', tags: ['Customers'], 'x-i18n': { it: { summary: 'Recupera un cliente' } },
      description: 'A customer of the mode of the credential; another mode\'s or company\'s is not found. Keys with `customers:read` or `customers:write`.',
      security, 'x-openfatture-scopes': ['customers:read'], headers, params: idParams,
      response: { 200: json('The customer.', customerSchema), ...problemResponses },
    },
  }, async request => present(await read((await authorized(request, 'customers.read')).scope, request.params.id)));

  api.patch('/customers/:id', {
    schema: {
      operationId: 'updateCustomer', summary: 'Update a customer', tags: ['Customers'], 'x-i18n': { it: { summary: 'Modifica un cliente' } },
      description: 'Changes a customer with a JSON Merge Patch (`application/json` or `application/merge-patch+json`). Invoices already issued keep the customer as it was (their own snapshot). Answers with the warnings and changes of the result. A `courtesy_copy` or `is_withholding_agent` sent in a partial patch becomes the customer\'s own value, so a default can be pinned; in the representation sent back (it carries `object`), a flag still showing its current value is no change, so sending the representation back changes nothing. A `type` change resets an unsent `courtesy_copy` to the new type\'s default; `is_withholding_agent` carries over between businesses, entities and PA.',
      security, 'x-openfatture-scopes': ['customers:write'], 'x-openfatture-merge-patch': true, 'x-openfatture-localised': true, headers, params: idParams, body: patchSchema,
      response: { 200: json('The customer, with its warnings and changes.', customerSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const resolved = await authorized(request, 'customers.write');
    const locale = request.locale!;
    // The warnings are localised (§2.2 "Errors"), so the body carries Content-Language like a problem.
    reply.header('Content-Language', locale);
    const body = Object.fromEntries(Object.entries(request.body).filter(([name]) => !READ_ONLY.includes(name)));
    // A representation sent back carries `object`: in it, the flags shown in effect are no change (below).
    const representation = request.body.object === 'customer';
    return withRetries(async () => {
      const current = await read(resolved.scope, request.params.id);
      const input = { ...current.party, ...(current.client_reference_id !== undefined ? { client_reference_id: current.client_reference_id } : {}) };
      // In a representation sent back, a flag still showing the customer's current value expresses no choice: unsent.
      // In any other patch a flag sent is the customer's own, so a default can be pinned, also with a delivery change.
      const shown = flagsOf(current.party);
      const sent = Object.fromEntries(Object.entries(body).filter(([name, value]) => !(representation && FLAGS.includes(name) && value === shown[name])));
      // A `type` change resets the unsent `courtesy_copy` (its default follows the type and delivery) to the new type's
      // default; `is_withholding_agent` means the same for businesses, entities and PA and carries over between them.
      const newType = typeof sent.type === 'string' && sent.type !== current.party.type ? sent.type : undefined;
      const resets = newType ? FLAGS.filter(name => !Object.hasOwn(sent, name) && (name === 'courtesy_copy' || !WITHHOLDING_TYPES.includes(newType))) : [];
      const patch = { ...Object.fromEntries(resets.map(name => [name, null])), ...sent };
      const merged = mergePatch(input, patch);
      const parsed = customerRequestSchema.safeParse(merged);
      if (!parsed.success) throw validationProblem(parsed.error, locale, merged);
      const { client_reference_id, ...party } = parsed.data;
      if (canonical(parsed.data) === canonical(input)) return present(current, await advisoriesOf(resolved.scope, current, locale));
      const { client_reference_id: _old, ...rest } = current;
      const record = customerRecordSchema.parse({ ...rest, party: party as Party, ...defined({ client_reference_id }), updated: now().toISOString(), version: current.version + 1 });
      const advisories = await advisoriesOf(resolved.scope, record, locale);
      await commit(resolved, locale, current, record);
      return present(record, advisories);
    });
  });

  api.delete('/customers/:id', {
    schema: {
      operationId: 'deleteCustomer', summary: 'Delete a customer', tags: ['Customers'], 'x-i18n': { it: { summary: 'Elimina un cliente' } },
      description: 'Deletes a customer and releases its `client_reference_id`. Invoices keep their own snapshot of it.',
      security, 'x-openfatture-scopes': ['customers:write'], headers, params: idParams,
      response: { 200: json('The deleted customer.', deletedSchema), ...problemResponses },
    },
  }, async request => {
    const resolved = await authorized(request, 'customers.write');
    return withRetries(async () => {
      const current = await read(resolved.scope, request.params.id);
      await commit(resolved, request.locale!, current, undefined);
      return { object: 'customer', id: current.id, livemode: current.livemode, deleted: true as const };
    });
  });
}
