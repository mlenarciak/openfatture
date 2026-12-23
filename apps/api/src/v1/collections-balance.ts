import { when, type Item } from '@openfatture/storage';
import { decimalToUnits, todayInRome, unitsToDecimal } from '@openfatture/domain';
import {
  creditBalanceKey, creditLinksQuery, documentOf, entityOf, invoiceRecordSchema, keys, type InvoiceRecord, type Storage, type TenantScope, type UnitOfWork,
} from '../repo/index.js';
import { canonical } from './canonical.js';
import { collectionState, item, type Credit, type OpenItem } from './collections-schema.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { credits } from './invoice-notes.js';
import { purchase } from './purchases-schema.js';

export const cents = (value: string) => decimalToUnits(value, 'amount');
export const eur = (value: bigint) => unitsToDecimal(value, 'amount');
export const conflict = () => new ProblemError('collection_conflict');
export const notFound = () => new ProblemError('resource_not_found');
export const damaged = () => new ProblemError('service_unavailable');
export const kindOf = (id: string) => id.startsWith('pur_') ? 'payable' as const : 'receivable' as const;

export function confirmed(row: InvoiceRecord) {
  return !!row.numbering && row.fiscal_issuance === 'issued' && (row.status === 'delivered' || row.status === 'not_delivered') &&
    !!row.sdi && !row.sdi.operator_alarm && !row.sdi.uncertain;
}

export function asInvoice(scope: TenantScope, raw: Item) {
  const invoice = entityOf(invoiceRecordSchema, raw);
  if (invoice.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'INV', invoice.id).sk) throw damaged();
  return invoice;
}

export function sourceOf(scope: TenantScope, raw: Item) {
  if (raw.object === 'purchase') {
    const row = purchase.parse(raw);
    if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'PUR', row.id).sk) throw damaged();
    return { side: 'payable' as const, id: row.id, number: row.number, counterparty: row.supplier.name ?? row.supplier.vat_number ?? '',
      source_version: row.version, date: row.date, due_date: row.due_date, delivery: 'received' as const, payable: row.payable };
  }
  const row = asInvoice(scope, raw);
  const doc = documentOf(row);
  if (!confirmed(row) || doc.type === 'credit_note' || cents(doc.totals.amount_payable) < 0n) return;
  const party = doc.customer_details;
  return { side: 'receivable' as const, id: row.id, number: row.numbering!.number, date: doc.date, due_date: doc.payment?.due_date ?? null,
    counterparty: 'name' in party ? party.name : [party.first_name, party.last_name].join(' '),
    delivery: row.status === 'delivered' ? 'delivered' as const : 'not_delivered' as const,
    source_version: row.version, payable: doc.totals.amount_payable };
}

export type Source = NonNullable<ReturnType<typeof sourceOf>>;
export const isCredit = (row: InvoiceRecord) => documentOf(row).type === 'credit_note' && !!row.origin_invoice;
export function creditOf(row: InvoiceRecord): Credit {
  const doc = documentOf(row);
  if (!isCredit(row) || !row.numbering || row.status === 'draft' || row.status === 'voided') throw damaged();
  return { id: row.id, version: row.version, number: row.numbering.number, date: doc.date, status: row.status,
    amount: doc.totals.amount_payable, origin_lines: row.origin_lines ?? null, applied: confirmed(row) };
}

// Only issued credits reduce the payable. A draft has no effect. Any unknown, pending or unmatched reservation blocks reminders.
async function adjustments(storage: Storage, scope: TenantScope, source: Source) {
  const empty = { rows: [] as Credit[], version: 0, review: false };
  if (source.side !== 'receivable') return empty;
  const repo = storage.repository;
  const stored = await repo.read(scope, creditBalanceKey(scope, source.id));
  if (!stored) return empty;
  const summary = credits.parse(stored);
  if (summary.source !== source.id || summary.amounts.total === undefined) throw damaged();
  const version = summary.version;
  const page = await repo.list(await storage.cursors(), { binding: { list: 'credit_links', scope, filters: { source: source.id } },
    query: creditLinksQuery(scope, source.id), consistent: true, limit: 64 });
  // Leave room for the grant and cash guards in a single transaction. Never silently truncate a balance.
  if (page.has_more) throw conflict();
  const rows: Credit[] = [];
  let gross = 0n;
  for (const link of page.items) {
    if (typeof link.note !== 'string' || link.source !== source.id || link.sk !== keys.creditLink(scope, source.id, link.note).sk) throw damaged();
    const raw = await repo.entity(scope, 'INV', link.note);
    if (!raw) throw conflict();
    const invoice = asInvoice(scope, raw);
    if (invoice.origin_invoice !== source.id || invoice.status === 'draft' || invoice.status === 'voided') throw conflict();
    gross += cents(documentOf(invoice).totals.document_total);
    rows.push(creditOf(invoice));
  }
  const review = gross !== BigInt(summary.amounts.total) || rows.some(note => !note.applied || cents(note.amount) < 0n);
  return { rows, version, review };
}

export function calculate(source: Pick<Source, 'payable' | 'due_date'>, paid: bigint, credited: bigint, today: string) {
  const net = cents(source.payable) - credited - paid;
  const remaining = net > 0n ? net : 0n;
  const excess = net < 0n ? -net : 0n;
  const status: OpenItem['status'] = excess ? 'excess' : !remaining ? 'settled' : (paid || credited) ? 'partial' : 'unpaid';
  const overdue = source.due_date && source.due_date < today && remaining > 0n ?
    Math.floor((Date.parse(today) - Date.parse(source.due_date)) / 86400000) : 0;
  return { paid: eur(paid), credited: eur(credited), remaining: eur(remaining), excess: eur(excess), status, overdue_days: overdue };
}

export async function inspectBalance(storage: Storage, scope: TenantScope, id: string, now: Date, given?: Source) {
  const incoming = kindOf(id) === 'payable';
  const repo = storage.repository;
  const raw = given ? undefined : await repo.entity(scope, incoming ? 'PUR' : 'INV', id);
  const source = given ?? (raw && sourceOf(scope, raw));
  if (!source || id !== source.id || source.side !== kindOf(id)) throw notFound();
  const stateKey = keys.entity(scope, 'COL', id);
  const [stored, notes] = await Promise.all([repo.read(scope, stateKey), adjustments(storage, scope, source)]);
  const state = stored ? collectionState.parse(stored) : undefined;
  if (state && (state.document !== id || cents(state.paid) < 0n)) throw damaged();
  const hold = state?.hold ?? null;
  const version = state?.version ?? 0;
  const applied = notes.rows.reduce((sum, note) => sum + (note.applied && cents(note.amount) > 0n ? cents(note.amount) : 0n), 0n);
  const totals = calculate(source, cents(state?.paid ?? '0.00'), applied, todayInRome(now));
  const balance_token = sha256(canonical({ scope, source, notes, version, hold, paid: totals.paid }));
  const data = item.parse({ object: 'open_item', company: scope.company, livemode: scope.mode === 'live', currency: 'EUR', ...source, ...totals,
    balance_token, version, hold, credits: notes.rows, credit_review: notes.review,
    reminder_eligible: source.delivery === 'delivered' && totals.overdue_days > 0 && !hold && !notes.review,
  });
  const fence = (unit: UnitOfWork) => {
    unit.check(keys.entity(scope, incoming ? 'PUR' : 'INV', id), when.eq('version', source.source_version), 'source');
    if (!incoming) {
      unit.check(creditBalanceKey(scope, id), notes.version ? when.eq('version', notes.version) : when.itemAbsent, 'credits');
      for (const note of notes.rows) unit.check(keys.entity(scope, 'INV', note.id), when.eq('version', note.version), 'credits');
    }
  };
  return { data, fence, stateKey, condition: version ? when.eq('version', version) : when.itemAbsent };
}
