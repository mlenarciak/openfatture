import { createHash } from 'node:crypto';
import { z } from 'zod';
import { decimalToUnits, invoiceInputSchema, invoiceToInput, type CompanyFiscalProfile, type Invoice } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import { creditBalanceKey, documentOf, keys, stampOf, type InvoiceRecord, type Repository, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { canonical } from './canonical.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';

const fields = invoiceInputSchema.shape;
export const adjustmentRequest = z.strictObject({
  origin_lines: z.array(z.int().positive()).min(1).max(500).optional().describe('One original line number per supplied adjustment line, in the same order. Only customer-entered lines with matching VAT are eligible.'),
  date: fields.date, series: fields.series, client_reference_id: fields.client_reference_id, lines: fields.lines.optional(),
  notes: fields.notes, expected_total: fields.expected_total, overrides: fields.overrides,
}).meta({ id: 'InvoiceAdjustmentRequest',
  description: 'Draft a linked adjustment. Omit lines to copy the original customer-entered lines with their original VAT. Supply replacement lines for a partial adjustment. Enter positive amounts. Date defaults to today in Rome and series to the original register. Payment terms, metadata and client reference are never copied. Set your own unique reference for retry recovery.',
  examples: [{ series: '06', client_reference_id: 'adjustment-21', notes: ['Rettifica concordata'] }],
});

export type AdjustmentType = 'credit_note' | 'debit_note';
export function issuerFingerprint(profile: CompanyFiscalProfile) {
  const { country, vat_number, tax_code } = profile.identity;
  return createHash('sha256').update(JSON.stringify([country, vat_number, tax_code])).digest('hex');
}

/** A file download or provider acknowledgement is not proof of issuance. A prior issuer must stay separate. */
export function requireOriginal(record: InvoiceRecord, profile: CompanyFiscalProfile) {
  if (record.origin_invoice || documentOf(record).type !== 'invoice' || !record.numbering ||
      record.fiscal_issuance !== 'issued' || !['delivered', 'not_delivered'].includes(record.status) ||
      !record.sdi || record.sdi.operator_alarm || record.sdi.uncertain || record.issuer_fingerprint !== issuerFingerprint(profile)) {
    throw new ProblemError('invoice_not_adjustable');
  }
  return record;
}

export function fenceOriginal(unit: UnitOfWork, scope: TenantScope, source: InvoiceRecord) {
  unit.check(keys.entity(scope, 'INV', source.id), when.eq('version', source.version), 'version');
}

function link(source: InvoiceRecord) {
  const id = source.sdi?.sdi_id;
  return { number: source.numbering!.number, date: documentOf(source).date, ...(id && /^\d{1,18}$/.test(id) ? { sdi_id: id } : {}) };
}

/** Use the frozen party, never a current address-book lookup. A defaulted ordinary rate must not drift with the profile. */
export function adjustmentInput(source: InvoiceRecord, type: AdjustmentType, body: z.output<typeof adjustmentRequest>, today: string) {
  const { origin_lines: _links, ...input } = body;
  const original = documentOf(source);
  const base = invoiceToInput(original);
  const inputLines = base.lines as Record<string, unknown>[];
  const items = original.lines.filter(line => !line.derived);
  const lines = body.lines ?? inputLines.map((line, i) => original.tax_regime === 'RF19' ? line : { ...line, vat: items[i]!.vat });
  // Carry only the supported tax declaration. Order references, historic payment terms and free text need fresh review.
  // Replacement lines carry a new fiscal decision. In particular, do not silently recharge
  // a stamp from the original on a small partial credit.
  const overrides = body.overrides ?? (body.lines === undefined ? base.overrides : undefined);
  const markers = original.altri_dati_gestionali?.filter(field => field.type === 'NB1');
  return {
    ...input, type, document_type: type === 'credit_note' ? 'TD04' : 'TD05', date: body.date ?? today,
    customer: original.customer_details, lines, series: body.series ?? source.numbering!.series_code,
    related_document: link(source), ...(original.operation_regime ? { operation_regime: original.operation_regime } : {}),
    ...(markers?.length ? { altri_dati_gestionali: markers } : {}),
    ...(overrides ? { overrides } : {}),
  };
}

function refuse(locale: Locale, pointer: string, code: string, en: string, it: string): never {
  throw new ProblemError('validation_failed', { errors: [{ pointer, code, detail: locale === 'it' ? it : en }] });
}

const cents = (value: string) => decimalToUnits(value, 'amount');
export function checkAdjustment(source: InvoiceRecord, document: Invoice, type: AdjustmentType, locale: Locale) {
  const original = documentOf(source);
  const held = (pointer: string) => refuse(locale, pointer, 'adjustment.original_mismatch',
    'This field must match the issued invoice and the selected kind of adjustment.',
    'Questo campo deve corrispondere alla fattura emessa e al tipo di rettifica scelto.');
  if (document.type !== type || document.document_type !== (type === 'credit_note' ? 'TD04' : 'TD05')) held('/type');
  // A foreign consumer's resolved IDs may depend on the company profile, even with an unchanged snapshot.
  if (typeof document.customer === 'string' || canonical(document.customer_details) !== canonical(original.customer_details)
    || canonical(document.customer_tax_ids) !== canonical(original.customer_tax_ids)) held('/customer');
  const insurance = (sale: Invoice) => sale.altri_dati_gestionali?.filter(field => field.type === 'NB1') ?? [];
  if (canonical(insurance(document)) !== canonical(insurance(original))) held('/altri_dati_gestionali');
  if (!document.related_document || canonical(document.related_document) !== canonical(link(source))) held('/related_document');
  if (document.tax_regime !== original.tax_regime || document.operation_regime !== original.operation_regime) held('/operation_regime');
  if (cents(document.totals.document_total) <= 0n) {
    refuse(locale, '/lines', 'adjustment.positive_total', 'Enter a positive adjustment amount. The note sets the sign.',
      'Indica un importo positivo. Il tipo di nota stabilisce il segno.');
  }
  const bands = amounts(document);
  if (type === 'credit_note') checkLimit(original, bands, locale);
  else if ([...bands.values()].some(amount => amount < 0n)) {
    refuse(locale, '/lines', 'adjustment.negative_debit_band',
      'A debit note cannot reduce the base or tax of a VAT category. Review separate credits and debits.',
      'Una nota di debito non può ridurre imponibile o imposta per aliquota o natura IVA. Verifica gli storni e gli addebiti separatamente.');
  }
}

/** Bound to the original numbered lines, separate from the FatturaPA document link. Never guess between two lines. */
export function lineOrigins(source: InvoiceRecord, document: Invoice, locale: Locale, supplied?: number[], copy = false) {
  const basis = documentOf(source).lines.filter(line => !line.derived);
  const lines = document.lines.filter(line => !line.derived);
  const matches = (a: Invoice['lines'][number], b: Invoice['lines'][number]) =>
    a.vat.rate === b.vat.rate && a.vat.nature === b.vat.nature;
  const unique = lines.map(line => {
    const candidates = basis.filter(old => matches(line, old));
    return candidates.length === 1 ? candidates[0]!.number : undefined;
  });
  const links = supplied ?? (copy ? basis.map(line => line.number) : unique.every(item => item !== undefined) ? unique : undefined);
  if (!links) return;
  if (links.length !== lines.length || links.some((value, index) => !basis.some(line => line.number === value && matches(line, lines[index]!)))) {
    refuse(locale, '/origin_lines', 'adjustment.line_origin', 'Link each line to an entered line on the original with matching VAT.',
      'Collega ogni riga a una riga inserita nel documento originale con la stessa IVA.');
  }
  if (document.type === 'credit_note') checkLimit(documentOf(source), amounts(document, links), locale);
  return links;
}

export const credits = z.looseObject({
  object: z.literal('invoice_credits'), source: z.string(), version: z.int().positive(),
  amounts: z.record(z.string(), z.string().regex(/^-?\d+$/)),
});
type Amounts = Map<string, bigint>;

/** Compare the gross amount and both base and tax per VAT category, independent of free-text legal references. */
function amounts(invoice: Invoice, links?: number[]): Amounts {
  const result: Amounts = new Map([['total', cents(invoice.totals.document_total)]]);
  if (links) {
    const rows = invoice.lines.filter(line => !line.derived);
    if (links.length !== rows.length) throw new Error('Dangling credit line links');
    rows.forEach((line, index) => {
      const field = 'line/' + links[index];
      result.set(field, (result.get(field) ?? 0n) + cents(line.amount));
    });
  }
  for (const row of invoice.vat_summary) {
    const key = row.nature ?? row.rate;
    for (const [part, value] of [['base', row.taxable_amount], ['vat', row.vat_amount]] as const) {
      const field = part + '/' + key;
      result.set(field, (result.get(field) ?? 0n) + cents(value));
    }
  }
  return result;
}

function checkLimit(original: Invoice, proposed: Amounts, locale: Locale) {
  const limit = amounts(original, original.lines.filter(line => !line.derived).map(line => line.number));
  for (const [field, value] of proposed) {
    const cap = limit.get(field) ?? 0n;
    if (cap < 0n ? value > 0n || value < cap : value < 0n || value > cap) {
      refuse(locale, '/lines', 'adjustment.credit_limit',
        'This credit exceeds the original or the remaining balance for a VAT category. Check existing credit notes and rounding.',
        'Lo storno supera l’importo originale o il residuo per aliquota o natura IVA. Verifica le note già emesse e gli arrotondamenti.');
    }
  }
}

/**
 * The same transaction reserves the fiscal number and the available credit, even across different series.
 * A rejection retains this reservation until an allowed reopen. A rejection of a second concurrent draft
 * cannot leave either a counter gap or a credit reservation behind.
 */
export async function creditReservation(
  repository: Repository, unit: UnitOfWork, scope: TenantScope, record: InvoiceRecord, locale: Locale, original?: InvoiceRecord,
) {
  if (!record.origin_invoice || documentOf(record).type !== 'credit_note') return;
  const key = creditBalanceKey(scope, record.origin_invoice);
  const found = await repository.read(scope, key);
  const last = found ? credits.parse(found) : undefined;
  if ((last && last.source !== record.origin_invoice) || (!original && !last)) throw new Error('Missing credit reservation');
  const next: Amounts = new Map(Object.entries(last?.amounts ?? {}).map(([name, value]) => [name, BigInt(value)]));
  for (const [field, value] of amounts(documentOf(record), record.origin_lines)) {
    next.set(field, (next.get(field) ?? 0n) + (original ? value : -value));
  }
  const link = keys.creditLink(scope, record.origin_invoice, record.id);
  if (original) {
    checkLimit(documentOf(original), next, locale);
    unit.put({ ...link, tenant: stampOf(scope), source: original.id, note: record.id }, { when: when.itemAbsent, label: 'version' });
  } else unit.delete(link, { when: when.or(when.itemAbsent, when.eq('note', record.id)), label: 'version' });
  if ((next.get('total') ?? -1n) < 0n) throw new Error('Inconsistent credit reservation');
  unit.put({
    ...key, tenant: stampOf(scope), object: 'invoice_credits', source: record.origin_invoice, version: (last?.version ?? 0) + 1,
    amounts: Object.fromEntries([...next].map(([name, value]) => [name, value.toString()])),
  }, { when: last ? when.eq('version', last.version) : when.itemAbsent, label: 'version' });
}
