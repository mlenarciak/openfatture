import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { civilDateSchema, todayInRome } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import {
  claimGuard, counterKey, counterSchema, entityOf, formatNumber, keys, listQuerySchema, SERIES_ID, seriesCodeKey, seriesListQuery, seriesSchema, stampOf,
  UnitOfWorkConflict, type Series, type Storage, type TenantScope,
} from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';

/** A legacy register can pre-allocate a number. Compare it before any render, reservation or send.
 * On a transaction race, finalization repeats the comparison with the newly read sequence. */
export function requireExpectedDocument(
  expected: { readonly expected_number?: string | undefined; readonly expected_date?: string | undefined },
  number: string, date: string, locale: 'it' | 'en',
) {
  const errors = [];
  if (expected.expected_number !== undefined && expected.expected_number !== number) errors.push({
    pointer: '/expected_number', code: 'numbering.number_mismatch',
    detail: locale === 'it' ? 'Il numero non coincide. Riconcilia il sezionale prima di procedere.' : 'The invoice number differs. Reconcile the register before proceeding.',
  });
  if (expected.expected_date !== undefined && expected.expected_date !== date) errors.push({
    pointer: '/expected_date', code: 'numbering.date_mismatch',
    detail: locale === 'it' ? 'La data del documento non coincide.' : 'The document date differs.',
  });
  if (errors.length) throw new ProblemError('validation_failed', { errors });
}

const authority = z.enum(['openfatture', 'erp']).describe('The single number writer, fixed for the life of this series. ERP registers are sandbox-only.');
const yearSchema = z.int().min(2000).max(2999);
export const MAX_REGISTER_SEQUENCE = 999_999_999;
const defaultFormat = '{seq}/{code}';
// A fixed separator and the immutable, unique code keep registered numbers disjoint from each other
// and from the existing unsuffixed FV sequence. Nine digits + slash + ten characters fit Numero.
const example = {
  object: 'numbering_series', numbering_authority: 'openfatture', id: 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: false, code: '01', is_default: false,
  format: defaultFormat, year: 2026, last_date: '2026-12-03', not_before: '2026-12-04', next_invoice_number: 213, next_number: '213/01',
};
const register = z.strictObject({
  numbering_authority: authority.optional().describe('Defaults to openfatture. Only an owner session can open a dedicated ERP register in test mode.'),
  confirm_external_writer: z.literal(true).optional().describe('Required only for erp. Confirm this register is reserved for numbers supplied by the ERP.'),
  code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,9}$/).describe('Unique, case-sensitive series code. Preserve leading zeros. FV belongs to the default series.'),
  format: z.string().regex(/^\{seq(?::[1-9])?\}\/\{code\}$/).optional().describe('Defaults to {seq}/{code}, for example 17/01. Use {seq:4}/{code} for 0017/01.'),
  year: yearSchema.describe('First calendar year, current year in Rome or next year. Each later year starts at 1.'),
  next_invoice_number: z.int().min(1).max(MAX_REGISTER_SEQUENCE).describe('First unallocated sequence in the opening year, after reconciling prior registers.'),
  last_date: civilDateSchema.optional().describe('Latest date already assigned in the opening year, if any. This date cannot be later than today in Rome.'),
  not_before: civilDateSchema.optional().describe('First permitted document date in the opening year. Defaults to last_date or 1 January.'),
}).meta({ id: 'CreateNumberingSeriesRequest', examples: [{ code: '01', year: 2026, next_invoice_number: 213, last_date: '2026-12-03', not_before: '2026-12-04' }] });
const view = z.object({
  numbering_authority: authority,
  object: z.literal('numbering_series'), id: z.string().regex(SERIES_ID), livemode: z.boolean(), code: z.string(),
  opening_state: z.enum(['pending', 'approved']).optional(), opening_id: z.string().optional(),
  is_default: z.boolean(), format: z.string(), year: yearSchema, last_date: civilDateSchema.nullable(), not_before: civilDateSchema.nullable(),
  next_invoice_number: z.int().positive().nullable(), next_number: z.string().nullable().describe('A preview only. Ordinary invoice finalization assigns OpenFatture numbers. An ERP series shows the next number expected from the external system. Null if unavailable.'),
}).meta({ id: 'NumberingSeries', examples: [example] });
const pageSchema = z.object({
  object: z.literal('list'), data: z.array(view), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'NumberingSeriesList', examples: [{ object: 'list', data: [example], has_more: false, next_cursor: null }] });

/** Reads see a just-created series, including immediately after client retry/recovery. */
export async function findSeries(storage: Storage, scope: TenantScope, code?: string): Promise<Series | undefined> {
  const codec = await storage.cursors();
  let cursor: string | null = null;
  do {
    const page = await storage.repository.list(codec, {
      binding: { list: 'series', scope, filters: {} }, query: seriesListQuery(scope), consistent: true, limit: 100, ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items) {
      const row = entityOf(seriesSchema, item);
      if (code === undefined ? row.default : row.code === code) return row;
    }
    cursor = page.next_cursor;
  } while (cursor);
  return undefined;
}

export function presentSeries(scope: TenantScope, series: Series, year: number, counter: z.output<typeof counterSchema> | undefined, firstYear: number) {
  const next = counter?.next ?? series.start ?? 1;
  const open = (counter !== undefined || year >= firstYear) && (!series.not_before || year >= Number(series.not_before.slice(0, 4)));
  const available = open && !counter?.opening_pending && (!(series.not_before || counter?.opening_id) || next <= MAX_REGISTER_SEQUENCE);
  return {
    object: 'numbering_series' as const, numbering_authority: series.numbering_authority ?? 'openfatture' as const, id: series.id, code: series.code, is_default: series.default ?? false,
    format: series.format ?? '{seq}', livemode: scope.mode === 'live', year,
    not_before: counter?.opening_not_before ?? series.not_before ?? null, last_date: counter?.last_date ?? null,
    ...(counter?.opening_pending ? { opening_state: 'pending' as const, opening_id: counter.opening_pending } :
      counter?.opening_id ? { opening_state: 'approved' as const, opening_id: counter.opening_id } : {}),
    next_invoice_number: available ? next : null, next_number: available ? formatNumber(series, next, year) : null,
  };
}

export function numberingRoutes(app: FastifyInstance, { storage, now }: { storage: Storage; now: () => Date }) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
  const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
  const repository = storage.repository;

  api.get('/numbering_series', {
    schema: {
      operationId: 'listNumberingSeries', summary: 'List invoice numbering series', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Elenca i sezionali' } },
      description: 'Read one year of invoice counters in this company and mode. The default year is the current year in Rome. A preview never reserves a number. Follow next_cursor with the same year. Requires invoice read access.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-default-sort': 'created asc', 'x-openfatture-response-headers': { 200: ['Link'] },
      headers, querystring: listQuerySchema.extend({ year: z.coerce.number().int().min(2000).max(2999).optional() }),
      response: { 200: json('Numbering series and current counters.', pageSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, 'invoices.read');
    const { scope } = access;
    const { limit, cursor, year = Number(todayInRome(now()).slice(0, 4)) } = request.query;
    const page = await repository.list(await storage.cursors(), {
      binding: { list: 'numbering_series', scope, filters: { year } }, query: seriesListQuery(scope), consistent: true, limit, ...(cursor !== undefined ? { cursor } : {}),
    });
    if (page.next_cursor) reply.header('Link', `</v1/numbering_series?${new URLSearchParams({ limit: String(limit), year: String(year), cursor: page.next_cursor })}>; rel="next"`);
    const created = Number(todayInRome(new Date(access.company.created)).slice(0, 4));
    const data = await Promise.all(page.items.map(async item => {
      const row = entityOf(seriesSchema, item);
      const counter = await repository.read(scope, counterKey(scope, row.id, year));
      return presentSeries(scope, row, year, counter && counterSchema.parse(counter), created);
    }));
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.post('/numbering_series', {
    schema: {
      operationId: 'createNumberingSeries', summary: 'Open a numbering series', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Apri un sezionale' } },
      description: 'Open an immutable annual register in this mode. Provide the reconciled next number, never a count of rows. Creating the same code again returns 409 and cannot reset a counter. Use an OpenFatture code in the series field of a draft. Owners, administrators or company:write keys. In test mode only, an owner session can instead declare an erp series with confirm_external_writer. Its code is excluded from in-app numbering in every year.',
      security, 'x-openfatture-scopes': ['company:write'], headers, body: register,
      response: { 201: json('The newly opened register.', view), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, 'company.settings.write');
    const { scope } = access;
    const stamp = now();
    const today = todayInRome(stamp);
    const currentYear = Number(today.slice(0, 4));
    const { code, year, format = defaultFormat, next_invoice_number: next, last_date, not_before = last_date ?? `${year}-01-01` } = request.body;
    const invalid = (pointer: string, en: string, it: string) => {
      throw new ProblemError('validation_failed', { errors: [{ pointer, code: 'numbering.invalid_opening', detail: request.locale === 'it' ? it : en }] });
    };
    const numbering_authority = request.body.numbering_authority ?? 'openfatture';
    const external = numbering_authority === 'erp';
    if (external && (scope.mode !== 'test' || access.actor.type !== 'user' ||
        access.subject.kind !== 'person' || access.subject.role !== 'owner')) throw new ProblemError('permission_denied');
    if (external !== !!request.body.confirm_external_writer) {
      invalid('/confirm_external_writer', 'Confirm the external writer only for a dedicated ERP register.',
        'Conferma la numerazione esterna solo per un sezionale dedicato al gestionale.');
    }
    if (year !== currentYear && year !== currentYear + 1) invalid('/year', 'Choose the current year or next year.', 'Scegli l’anno in corso o quello successivo.');
    if (last_date && (!last_date.startsWith(year + '-') || last_date > today || next === 1)) {
      invalid('/last_date', 'Check the last assigned date and next number.', 'Controlla la data dell’ultimo numero assegnato e il prossimo numero.');
    }
    if (!not_before.startsWith(year + '-') || (last_date && not_before < last_date)) {
      invalid('/not_before', 'Choose a date in the opening year on or after the last assigned date.', 'Scegli una data dell’anno di apertura non precedente all’ultima data assegnata.');
    }
    // Existing FV rows predate the uniqueness guard. The conditional claim below also fences racing creates.
    if (code === 'FV' || await findSeries(storage, scope, code)) throw new ProblemError('numbering_series_exists');
    const id = `ser_${ulid(stamp.getTime())}`;
    const tenant = stampOf(scope);
    const row = { object: 'numbering_series' as const, id, code, numbering_authority, default: false, format, not_before, start: 1, livemode: scope.mode === 'live', created: stamp.toISOString(), updated: stamp.toISOString(), version: 1 };
    const counter = { object: 'series_counter', series: id, year, next, ...(last_date ? { last_date } : {}) };
    const unit = repository.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    if (external && access.actor.type === 'user') {
      unit.check(keys.companyMember(scope, access.actor.subject),
        when.and(when.eq('subject', access.actor.subject), when.eq('role', 'owner')), 'operator');
    }
    unit.include(claimGuard(seriesCodeKey(scope, code), id, scope), 'code');
    unit.put({ ...keys.entity(scope, 'SER', id), tenant, ...row }, { when: when.itemAbsent, label: 'series' });
    unit.put({ ...counterKey(scope, id, year), tenant, ...counter }, { when: when.itemAbsent, label: 'counter' });
    const data = presentSeries(scope, row, year, counter, year);
    try {
      await unit.commit({
        event: { type: 'numbering_series.created', object: data },
        audit: { action: 'numbering_series.create', target: id, details: { code, year, next, not_before, format, numbering_authority } },
      });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      throw new ProblemError(error.labels.includes('code') ? 'numbering_series_exists' : 'concurrent_modification');
    }
    return reply.code(201).send(data);
  });
}
