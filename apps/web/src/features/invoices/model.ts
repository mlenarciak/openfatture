/**
 * The invoice editor's model (plan §2.1.4, §3.3; PR-40): the `/v1` types it reads, the form state, and the canonical
 * input it sends (`POST /v1/invoices`, a JSON Merge Patch for `PATCH`, the same body for preview and validate).
 */
import type { components } from '@/api/v1-schema';
import type { Locale, MessageKey } from '@/i18n';
import { fromValue, typed, type Amount } from './money';

export type Invoice = components['schemas']['Invoice'];
export type InvoiceListItem = components['schemas']['InvoiceListItem'];
export type Preview = components['schemas']['InvoicePreview'];
export type Validation = components['schemas']['InvoiceValidation'];
export type Customer = components['schemas']['Customer'];
export type CustomerRequest = components['schemas']['CustomerCreateRequest'];
export type Transmission = components['schemas']['Transmission'];
export type Profile = components['schemas']['FiscalProfile'];
export const METHODS = ['MP05', 'MP01', 'MP02', 'MP08'] as const;
export type Status = Invoice['status'];
export type Party = Invoice['customer_details'];
type CreateRequest = components['schemas']['InvoiceCreateRequest'];

/** Query keys: per company and mode, so a switch never shows another company's (or mode's) invoices. */
function partitionKeys(mode: 'test' | 'live') {
  const scope = (company: string) => mode === 'live' ? ['v1', company, 'live', 'direct'] as const : ['v1', company, 'test'] as const;
  return {
    deliveries: (company: string) => [...scope(company), 'delivery_notes'] as const,
    foreign: (company: string) => [...scope(company), 'foreign_purchases'] as const,
    recurring: (company: string) => [...scope(company), 'recurring_invoices'] as const,
    quotes: (company: string) => [...scope(company), 'quotes'] as const,
    balances: (company: string) => [...scope(company), 'open_items'] as const,
    invoices: (company: string) => [...scope(company), 'invoices'] as const,
    lists: (company: string) => [...scope(company), 'invoices', 'lists'] as const,
    invoice: (company: string, id: string) => [...scope(company), 'invoices', id] as const,
    received: (company: string) => [...scope(company), 'received'] as const,
    transmissions: (company: string, id: string) => [...scope(company), 'invoices', id, 'transmissions'] as const,
    products: (company: string) => [...scope(company), 'products'] as const,
    customers: (company: string) => [...scope(company), 'customers'] as const,
    customer: (company: string, id: string) => [...scope(company), 'customers', 'one', id] as const,
    profile: (company: string) => [...scope(company), 'profile'] as const,
    series: (company: string) => [...scope(company), 'numbering_series'] as const,
    previews: (company: string) => [...scope(company), 'preview'] as const,
    preview: (company: string, body: string) => [...scope(company), 'preview', body] as const,
  };
}
export const keys = partitionKeys('test');
export const directKeys = partitionKeys('live');
/** `If-Match` for a write after reading `version` (the API's `ETag`). */
export const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });

/** The server scopes this to the caller, company, mode and action URL. Keep the same key on a manual retry. */
export const actionHeaders = ({ id, version }: Pick<Invoice, 'id' | 'version'>) => ({
  ...ifMatch(version), 'Idempotency-Key': `ui_${id}_${version}`,
});

/** Statuses while the transmission is open: the page polls the invoice. */
export const IN_FLIGHT: readonly Status[] = ['submitting', 'submitted'];

/** One read per visible page. The receipt consumer keeps running without a browser. */
export function nextListRefresh(state: { data?: { data: InvoiceListItem[] }; error: unknown; dataUpdateCount: number }) {
  if (state.error || !state.data?.data.some(item => IN_FLIGHT.includes(item.status))) return false;
  return state.dataUpdateCount < 5 ? 5000 : 30_000;
}
/** Statuses after a send (§3.8): the invoice page shows the timeline. */
export const SENT: readonly Status[] = ['submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'];
export const STATUSES: readonly Status[] = ['draft', 'finalized', 'voided', ...SENT];
/** A status's message key; a status this build does not know yet (the API may add some) reads as "unknown". */
export const statusKey = (status: string, group: 'status' | 'explain' = 'status') => ((STATUSES as readonly string[]).includes(status) ? `invoices.${group}.${status}` : `invoices.${group}.unknown`) as MessageKey;
/**
 * A status's label: in test mode a sent invoice's is the simulator's ("Consegna simulata"), with no claim of fiscal
 * issuance; an RC for a customer abroad is an acceptance (SdI delivers nothing under XXXXXXX).
 */
export function statusLabel(status: string, livemode: boolean, abroad = false): MessageKey {
  const key = status === 'delivered' && abroad ? 'deliveredForeign' : status;
  if (!livemode && SENT.includes(status as Status)) return `invoices.statusTest.${key}` as MessageKey;
  return key === 'deliveredForeign' ? 'invoices.status.deliveredForeign' : statusKey(status);
}

/**
 * The XML link the API hands over, opened only when it is this origin's or the shape `presignGet` gives: a signed
 * https link on an S3 bucket's regional host (`<bucket>.s3.<region>.amazonaws.com`), with no port or user info.
 */
export function downloadable(link: string, here?: string): URL | undefined {
  try {
    const url = new URL(link, here);
    if (here && url.origin === new URL(here).origin) return url;
    const storage = url.protocol === 'https:' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.s3\.[a-z]{2}(-[a-z]+)+-\d\.amazonaws\.com$/.test(url.hostname);
    return storage && !url.port && !url.username && !url.password && url.searchParams.has('X-Amz-Signature') ? url : undefined;
  } catch { return undefined; }
}

export type LineDraft = { key: string; description: string; quantity: Amount; price: Amount; vat: string; nature?: string; reference?: string; source: Record<string, unknown> };
export type EditorDraft = {
  /** A saved customer's ID, or the inline party of a draft written through the API. */
  customer?: string | Party | CustomerRequest; customerName: string;
  /** Empty: the draft is dated the day it is derived, and finalize fixes it. */
  date: string; dueDate: string; method: string; notes: string; lines: LineDraft[];
  /** The bank account the draft already names (kept); none: the profile's default goes with a bank transfer. */
  iban: string;
  /** The chosen customer's type: an RF01 line's VAT for a customer abroad is not a domestic rate. */
  customerType?: string;
  /** The form tracks direct user choices independently of defaults and preserved API settings. */
  choices?: Partial<InvoiceChoices>;
  /** Original document settings including fields the operator cannot edit. */
  extra: Record<string, unknown>;
};

let counter = 0;
export const newLine = (locale: Locale): LineDraft => ({ key: `line-${++counter}`, description: '', quantity: typed('1', locale, 'quantity'), price: { text: '', problem: 'empty' }, vat: '', source: {} });
/** A new invoice, paid by bank transfer (MP05) unless changed. */
export const emptyDraft = (locale: Locale): EditorDraft => ({ customerName: '', date: '', dueDate: '', method: 'MP05', notes: '', lines: [newLine(locale)], iban: '', extra: {} });
/** Input members of a stored draft the form does not edit: sent whole for the preview and the file check, so they show what finalize will derive. */
const KEPT = ['type', 'client_reference_id', 'series', 'operation_regime', 'overrides', 'references', 'related_document', 'altri_dati_gestionali', 'fatturapa_overrides', 'metadata'] as const;

/** Line members only `derive()` writes: dropped when a line goes back (it would warn `line.output_field_ignored`). */
const LINE_OUTPUT = ['number', 'amount', 'counts_as_revenue', 'withholding', 'derived', 'derived_by'];
const name = (party: Party) => ('name' in party ? party.name : `${party.first_name} ${party.last_name}`);

/** The form state of a stored draft: its own lines and notes (never the derived ones), as written. */
export function draftOf(invoice: Invoice, locale: Locale): EditorDraft {
  const lines = invoice.lines.filter(line => !line.derived).map((line): LineDraft => {
    const source = Object.fromEntries(Object.entries(line).filter(([key]) => !LINE_OUTPUT.includes(key)));
    const explicit = line.vat_source === 'input' ? line.vat : undefined;
    return {
      key: `line-${++counter}`, description: line.description, quantity: fromValue(line.quantity ?? '1', locale, 'quantity'), price: fromValue(line.unit_price, locale, 'price'),
      vat: explicit?.rate ?? '', nature: explicit?.nature, reference: explicit?.legal_reference, source,
    };
  });
  const stored = invoice as unknown as Record<string, unknown>;
  const extra = Object.fromEntries(KEPT.filter(key => stored[key] !== undefined && stored[key] !== null).map(key => [key, stored[key]]));
  // The document type only when it is not the plain invoice's, so a default stays a default.
  if (invoice.document_type && invoice.document_type !== 'TD01') extra.document_type = invoice.document_type;
  const { method: _method, due_date: _due, iban: _iban, amount: _amount, ...terms } = (invoice.payment ?? {}) as Record<string, unknown>;
  if (Object.keys(terms).length) extra.payment = terms;
  return {
    customer: invoice.customer, customerName: name(invoice.customer_details), customerType: invoice.customer_details.type, extra, date: invoice.date_source === 'input' ? invoice.date : '',
    dueDate: invoice.payment?.due_date ?? '', method: invoice.payment?.method ?? '', iban: invoice.payment?.iban ?? '',
    notes: invoice.notes.filter(note => !note.derived).map(note => note.text).join('\n'), lines: lines.length ? lines : [newLine(locale)],
  };
}

/** A new ordinary invoice can start with visible values from another, never its accounting or payment choices. */
export function canCopy(invoice: Invoice) {
  return invoice.type === 'invoice' && invoice.document_type === 'TD01' && typeof invoice.customer === 'string'
    && !invoice.livemode && (invoice.tax_regime === 'RF19' || invoice.tax_regime === 'RF01')
    && invoice.lines.every(line => line.derived || (!line.unit_price.startsWith('-') && (invoice.tax_regime === 'RF19' || !(line.vat_source === 'input' && line.vat.nature))));
}
export function copyOf(invoice: Invoice, locale: Locale): EditorDraft {
  if (!canCopy(invoice)) return emptyDraft(locale);
  const { customer, customerName, customerType, lines } = draftOf(invoice, locale);
  return {
    ...emptyDraft(locale), customer, customerName, customerType,
    lines: lines.map(({ description, price, quantity, vat, reference }) => ({ ...newLine(locale), description, price, quantity, ...(invoice.tax_regime === 'RF01' ? { vat, reference } : {}) })),
  };
}

/** What the form still lacks before it can be previewed or saved: the customer, or a line without description or price. */
export const incomplete = (draft: EditorDraft) => !draft.customer || draft.lines.some(line => !line.description.trim() || !line.price.value || (line.quantity.text.trim() !== '' && !line.quantity.value));

type Switch = 'yes' | 'no' | '';
export type InvoiceChoices = { series: string; document: string; operation: string; duty: Switch; recharge: Switch; nb1: boolean };
const choice = (value: boolean | undefined): Switch => value === undefined ? '' : value ? 'yes' : 'no';

export function invoiceChoices(draft: EditorDraft): InvoiceChoices {
  const extra = draft.extra as Partial<Invoice>;
  const stamp = extra.overrides?.stamp_duty;
  return {
    series: extra.series ?? '', document: extra.document_type ?? 'TD01', operation: extra.operation_regime ?? '',
    duty: choice(stamp?.applies), recharge: choice(stamp?.charge_customer),
    nb1: extra.altri_dati_gestionali?.some(item => item.type === 'NB1') ?? false, ...draft.choices,
  };
}

/** A PATCH names only settings the operator changed. An explicit reset removes the prior override. */
function choiceInput(draft: EditorDraft, patch: boolean) {
  const input = draft.choices;
  if (!input) return {};
  const original = draft.extra as Partial<Invoice>;
  const linked = original.type === 'credit_note' || original.type === 'debit_note';
  const clear = patch ? null : undefined;
  const changes: Record<string, unknown> = {};
  if (!linked && input.document !== undefined) changes.document_type = input.document;
  if (!linked && input.operation !== undefined) changes.operation_regime = input.operation || clear;
  if (input.series !== undefined) changes.series = input.series || clear;
  if (input.duty !== undefined || input.recharge !== undefined) {
    const stamp = { ...(patch ? {} : original.overrides?.stamp_duty) } as Record<string, unknown>;
    if (input.duty !== undefined) stamp.applies = input.duty ? input.duty === 'yes' : clear;
    if (input.recharge !== undefined) stamp.charge_customer = input.recharge ? input.recharge === 'yes' : clear;
    changes.overrides = { ...(patch ? {} : original.overrides), stamp_duty: stamp };
  }
  if (input.nb1 !== undefined) {
    const entries = original.altri_dati_gestionali ?? [];
    const others = entries.filter(entry => entry.type !== 'NB1');
    changes.altri_dati_gestionali = input.nb1
      ? entries.length > others.length ? entries : [...entries, { type: 'NB1' }]
      : others.length ? others : clear;
  }
  return changes;
}

/**
 * The canonical input (§3.3) of the form. `patch: true` writes a JSON Merge Patch of the stored input: a field the
 * form cleared is `null` (removed), objects name each member they replace, and arrays (lines, notes) go whole.
 * `iban` (the draft's own, else the profile's default) goes with a bank transfer (MP05): derive() does not add it.
 * A due date goes only with a payment method: without one, the file has no payment block.
 */
export function bodyOf(draft: EditorDraft, { patch = false, iban }: { patch?: boolean; iban?: string } = {}): CreateRequest {
  // Preserve explicit foreign VAT on an imported draft. A new zero-rated line supplies its own nature.
  const abroad = draft.customerType === 'foreign_business';
  const unset = patch ? null : undefined;
  const lines = draft.lines.map(line => {
    // A rate chosen here (RF01) is explicit, and an explicit VAT sent back unchanged keeps its nature. A defaulted one
    // (regime, profile) is not sent: derive() works it out again, so it follows a change of customer or profile.
    const { vat, vat_source, quantity: _quantity, ...kept } = line.source as { vat?: Invoice['lines'][number]['vat']; vat_source?: string; quantity?: unknown };
    const previous = vat_source === 'input' && vat?.rate === line.vat ? vat : undefined;
    const nature = line.vat === '0.00' ? (line.nature ?? previous?.nature) || undefined : undefined;
    const legal_reference = (line.reference ?? previous?.legal_reference)?.trim() || undefined;
    const useRate = line.vat && (!abroad || previous || line.vat === '0.00');
    const chosen = useRate ? { vat: { rate: line.vat, nature, legal_reference }, vat_source: 'input' } : {};
    return { ...kept, ...chosen, description: line.description.trim(), unit_price: line.price.value!, ...(line.quantity.value ? { quantity: line.quantity.value } : {}) };
  });
  const account = draft.iban || iban;
  const kept = patch ? {} : draft.extra;
  const terms = patch ? {} : (draft.extra.payment as Record<string, unknown> | undefined) ?? {};
  const payment = draft.method ? { ...terms, method: draft.method, due_date: draft.dueDate || unset, iban: draft.method === 'MP05' && account ? account : unset } : unset;
  // A merge patch leaves the kept members as stored; the full body (preview, file check, create) names them.
  const lockedCustomer = patch && (draft.extra.type === 'credit_note' || draft.extra.type === 'debit_note');
  const body = { ...kept, ...choiceInput(draft, patch), customer: lockedCustomer ? undefined : draft.customer, lines, date: draft.date || unset, payment, notes: draft.notes.trim() ? [draft.notes.trim()] : unset };
  return JSON.parse(JSON.stringify(body)) as CreateRequest;
}
