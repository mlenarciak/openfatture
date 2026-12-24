/**
 * Customers (plan §2.1.4 "Customers", §3.3 `Party`; PR-28's API, PR-40's screens): `/clienti` lists, creates and
 * edits them, and the editor's smart customer field finds one or creates it inline. A pasted partita IVA asks VIES
 * for the name; a pasted 16-character codice fiscale switches to a private customer.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, LoaderCircle, PencilLine, Plus, Search, UserRound } from 'lucide-react';
import { validateCodiceFiscale, validatePartitaIva } from '@openfatture/domain/identifiers';
import { useBilling } from './billing';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { errorMessage, useI18n, type MessageKey } from '@/i18n';
import { useRights } from '../access/rights';
import { Button } from '@/components/ui/button';
import { ChoiceField, TextField, useFocusFirstError, Why } from '@/components/form-fields';
import { ApiSnippet } from './api-snippet';
import type { Customer, CustomerRequest } from './model';
import { markUnsaved } from '@/api';
import { italianVat } from '../onboarding/draft';
import { Pager, usePages } from './pagination';
import { Failure, PageTitle, Pending } from './routes';

const TYPES = ['it_business', 'it_individual', 'it_entity', 'foreign_business', 'foreign_individual'] as const;
type Type = (typeof TYPES)[number];
type Delivery = 'recipient_code' | 'pec' | 'none';
const FIELDS = ['name', 'first_name', 'last_name', 'vat_number', 'tax_code', 'country', 'tax_id', 'street', 'street_number', 'postal_code', 'city', 'province', 'recipient_code', 'pec', 'email'] as const;
type Field = (typeof FIELDS)[number];
type Form = { type: Type | ''; delivery: Delivery | '' } & Record<Field, string>;
const blank = (): Form => ({ type: '', delivery: '', ...Object.fromEntries(FIELDS.map(field => [field, ''])) as Record<Field, string> });

const person = (type: Type | '') => type === 'it_individual' || type === 'foreign_individual';
const italian = (type: Type | '') => type.startsWith('it_');
/** The fields a type shows, in order; optional ones say so. */
function fieldsOf(form: Form): { field: Field; optional?: boolean }[] {
  const { type } = form;
  if (!type) return [];
  const names: Field[] = person(type) ? ['first_name', 'last_name'] : ['name'];
  const ids: { field: Field; optional?: boolean }[] = type === 'it_business' ? [{ field: 'vat_number' }, { field: 'tax_code', optional: true }]
    : italian(type) ? [{ field: 'tax_code' }] : [{ field: 'country' }, { field: 'tax_id', optional: type === 'foreign_individual' }];
  const address: { field: Field; optional?: boolean }[] = [{ field: 'street' }, { field: 'street_number', optional: true }, { field: 'postal_code', optional: !italian(type) }, { field: 'city' }, ...(italian(type) ? [{ field: 'province' as const }] : [])];
  const delivery: { field: Field }[] = type === 'it_business' || type === 'it_entity' ? form.delivery === 'recipient_code' ? [{ field: 'recipient_code' }] : form.delivery === 'pec' ? [{ field: 'pec' }] : [] : [];
  return [...names.map(field => ({ field })), ...ids, ...address, ...delivery, { field: 'email', optional: true }];
}

/** What the browser can tell before the API does: required fields, identifier checksums, formats (the API decides). */
export function localErrors(form: Form): Partial<Record<Field | 'type' | 'delivery', MessageKey>> {
  const errors: Partial<Record<Field | 'type' | 'delivery', MessageKey>> = {};
  if (!form.type) return { type: 'customers.errors.type' };
  for (const { field, optional } of fieldsOf(form)) if (!optional && !form[field].trim()) errors[field] = 'onboarding.f.errors.required';
  const value = (field: Field) => form[field].replace(/\s+/g, '').toUpperCase();
  if (form.type === 'it_business' && value('vat_number') && !validatePartitaIva(italianVat(form.vat_number)).valid) errors.vat_number = 'customers.errors.vatNumber';
  const cf = value('tax_code');
  if (cf && italian(form.type)) {
    const check = validateCodiceFiscale(cf);
    if (!check.valid || (form.type === 'it_individual' && cf.length !== 16) || (form.type === 'it_entity' && cf.length !== 11)) errors.tax_code = form.type === 'it_individual' ? 'customers.errors.taxCodePerson' : form.type === 'it_entity' ? 'customers.errors.taxCodeEntity' : 'customers.errors.taxCode';
  }
  if (italian(form.type) && form.postal_code.trim() && !/^\d{5}$/.test(form.postal_code.trim())) errors.postal_code = 'customers.errors.postalCode';
  if (italian(form.type) && form.province.trim() && !/^[A-Za-z]{2}$/.test(form.province.trim())) errors.province = 'customers.errors.province';
  if (!italian(form.type) && form.country.trim() && (!/^[A-Za-z]{2}$/.test(form.country.trim()) || value('country') === 'IT')) errors.country = 'customers.errors.country';
  if ((form.type === 'it_business' || form.type === 'it_entity') && !form.delivery) errors.delivery = 'customers.errors.delivery';
  if ((form.type === 'it_business' || form.type === 'it_entity') && form.delivery === 'recipient_code' && value('recipient_code') && !/^[A-Z0-9]{7}$/.test(value('recipient_code'))) errors.recipient_code = 'customers.errors.recipientCode';
  return errors;
}

/**
 * The request of the form. `patch: true` writes a JSON Merge Patch (RFC 7396, objects merge): a field the form
 * cleared, and the delivery channels not chosen, are `null`, so they are removed rather than kept.
 */
export function requestOf(form: Form, patch = false): CustomerRequest {
  const unset = patch ? null : undefined;
  const text = (field: Field) => form[field].trim() || unset;
  const code = (field: Field) => form[field].replace(/\s+/g, '').toUpperCase() || unset;
  const type = form.type as Type;
  const address = italian(type)
    ? { street: text('street'), street_number: text('street_number'), postal_code: text('postal_code'), city: text('city'), province: code('province') }
    : { street: text('street'), street_number: text('street_number'), postal_code: text('postal_code'), city: text('city'), country: code('country') };
  const names = person(type) ? { first_name: text('first_name'), last_name: text('last_name') } : { name: text('name') };
  const ids = type === 'it_business' ? { vat_number: italianVat(form.vat_number) || unset, tax_code: code('tax_code') } : italian(type) ? { tax_code: code('tax_code') } : { country: code('country'), tax_id: code('tax_id') };
  const channel = (name: Delivery, value: unknown) => (form.delivery === name ? value : unset);
  const delivery = type === 'it_business' || type === 'it_entity' ? { delivery: { recipient_code: channel('recipient_code', code('recipient_code')), pec: channel('pec', text('pec')), none: channel('none', true) } } : {};
  return JSON.parse(JSON.stringify({ type, ...names, ...ids, address, ...delivery, email: text('email') })) as CustomerRequest;
}

/** A saved customer as the form's answers. */
function formOf(customer: Customer): Form {
  const form = blank();
  const source = customer as unknown as Record<string, unknown> & { address: Record<string, string | undefined>; delivery?: { recipient_code?: string; pec?: string } };
  for (const field of FIELDS) if (typeof source[field] === 'string') form[field] = source[field];
  for (const field of ['street', 'street_number', 'postal_code', 'city', 'province'] as const) form[field] = source.address[field] ?? '';
  if (!italian(customer.type as Type)) form.country = (source.country as string | undefined) ?? source.address.country ?? '';
  form.type = (TYPES as readonly string[]).includes(customer.type) ? customer.type as Type : '';
  form.delivery = source.delivery?.recipient_code ? 'recipient_code' : source.delivery?.pec ? 'pec' : 'none';
  form.recipient_code = source.delivery?.recipient_code ?? '';
  form.pec = source.delivery?.pec ?? '';
  return form;
}

/** A customer's name as invoices show it. */
export const customerName = (customer: Customer | CustomerRequest) => ('name' in customer ? customer.name : `${customer.first_name} ${customer.last_name}`);
/**
 * A pasted identifier: 11 digits are a partita IVA, except a numeric codice fiscale starting with 8 or 9 (an entity
 * without VAT, such as a condominium or an association); 16 characters are a person's codice fiscale.
 */
export function prefillOf(text: string): Partial<Form> {
  const value = text.replace(/\s+/g, '').toUpperCase().replace(/^IT(?=\d{11}$)/, '');
  if (/^[89]\d{10}$/.test(value)) return { type: 'it_entity', tax_code: value };
  if (/^\d{11}$/.test(value)) return { type: 'it_business', vat_number: value };
  if (/^[A-Z0-9]{16}$/.test(value) && /[A-Z]/.test(value)) return { type: 'it_individual', tax_code: value };
  return text.trim() ? { name: text.trim() } : {};
}
/** The API's pointer (`/address/postal_code`, `/delivery/recipient_code`) as the form's field. */
function fieldOf(pointer: string | undefined): Field | 'delivery' | undefined {
  const parts = (pointer ?? '').split('/').filter(Boolean);
  if (parts[0] === 'delivery') return parts[1] === 'pec' ? 'pec' : parts[1] === 'recipient_code' ? 'recipient_code' : 'delivery';
  const last = parts.at(-1);
  return (FIELDS as readonly string[]).includes(last ?? '') ? last as Field : undefined;
}

const LABELS: Record<Field, MessageKey> = {
  name: 'customers.fields.name', first_name: 'onboarding.f.identity.firstName', last_name: 'onboarding.f.identity.lastName', vat_number: 'onboarding.f.identity.vatNumber.label',
  tax_code: 'onboarding.f.identity.taxCode.label', country: 'customers.fields.country', tax_id: 'customers.fields.taxId', street: 'onboarding.f.identity.address.street',
  street_number: 'onboarding.f.identity.address.number', postal_code: 'onboarding.f.identity.address.postalCode', city: 'onboarding.f.identity.address.city',
  province: 'onboarding.f.identity.address.province', recipient_code: 'customers.fields.recipientCode', pec: 'customers.fields.pec', email: 'customers.fields.email',
};

/**
 * The customer form: create (`POST /v1/customers`) or edit (`PATCH`). Shared by `/clienti` and the editor, on every
 * screen size, so mobile and desktop validate alike. The API's refusals stay on their field until it changes.
 */
export function CustomerForm({ company, customer, prefill, onSaved, onCancel, inline = false, describedBy, onDirty, onRecipient, forQuote, fixedIdentity = false }: {
  company: string; customer?: Customer; prefill?: Partial<Form>; onSaved: (customer: Customer, notes: string[]) => void; onCancel: () => void;
  /** Inside the editor: the editor's own error about it (its submit names it), and whether anything was typed. */
  onRecipient?: (party: CustomerRequest) => void; forQuote?: boolean; fixedIdentity?: boolean;
  inline?: boolean; describedBy?: string; onDirty?: (dirty: boolean) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const cache = useQueryClient();
  const { keys, api, live, customerAt } = useBilling(company);
  const [form, setForm] = useState<Form>(() => ({ ...(customer ? formOf(customer) : blank()), ...prefill }));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [others, setOthers] = useState<string[]>([]);
  const [server, setServer] = useState<Partial<Record<Field | 'delivery', string>>>({});
  // Opened: its title takes the focus, so a keyboard or screen-reader user lands in the form.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const [initial] = useState(() => JSON.stringify(form));
  const changed = JSON.stringify(form) !== initial;
  useEffect(() => { onDirty?.(changed); }, [changed, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const lookupVersion = useRef(0);
  const automaticName = useRef<string>(undefined);
  const [vies, setVies] = useState<{ busy?: boolean; text?: string }>({});
  const { form: ref, focusFirstError } = useFocusFirstError();
  const id = useId();
  const local = localErrors(form);
  const shown = (field: Field | 'type' | 'delivery') => server[field as Field] ?? (submitted && local[field] ? t(local[field]!) : undefined);
  const set = (field: Field | 'type' | 'delivery', value: string) => {
    const resetLookup = field === 'vat_number' || field === 'type';
    if (resetLookup) { lookupVersion.current++; setVies({}); }
    const clearName = resetLookup && automaticName.current === form.name;
    if (resetLookup || field === 'name') automaticName.current = undefined;
    setForm(current => ({ ...current, ...(clearName ? { name: '' } : {}), [field]: value }));
    setServer(current => { const next = { ...current }; delete next[field as Field]; return next; });
  };
  async function lookup(number = form.vat_number) {
    const version = ++lookupVersion.current;
    setVies({ busy: true });
    try {
      const answer = await unwrap(boundV1().POST('/v1/lookups/vat', { body: { vat_number: italianVat(number) } }));
      if (version !== lookupVersion.current) return;
      if (answer.result === 'valid' && answer.name && !form.name.trim()) {
        automaticName.current = answer.name;
        setForm(current => (current.name.trim() ? current : { ...current, name: answer.name! }));
      }
      setVies({ text: answer.result === 'valid' ? t('customers.vies.valid', { name: answer.name ?? t('customers.vies.noName') }) + (answer.address ? ` · ${answer.address.replace(/\n/g, ', ')}` : '') : answer.message ?? t('customers.vies.unavailable') });
    } catch (error) { if (version === lookupVersion.current) setVies({ text: errorMessage(error, i18n) }); }
  }
  // A pasted partita IVA: VIES is asked once, when the form opens with it.
  useEffect(() => { if (!fixedIdentity && lookupVersion.current === 0 && prefill?.vat_number && validatePartitaIva(prefill.vat_number).valid) void lookup(prefill.vat_number); }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    setSubmitted(true); setFailure(''); setOthers([]);
    if (Object.keys(local).length) { focusFirstError(); return; }
    if (onRecipient) { onRecipient(requestOf(form)); return; }
    lookupVersion.current++;
    setVies(current => ({ ...current, busy: false }));
    setBusy(true);
    try {
      const saved = customer
        ? await unwrap(api.PATCH('/v1/customers/{id}', { params: { path: { id: customer.id } }, body: requestOf(form, true) as never }))
        : await unwrap(api.POST('/v1/customers', { body: requestOf(form) }));
      customerAt(saved, customer?.id ?? saved.id);
      await cache.invalidateQueries({ queryKey: keys.customers(company) });
      // A changed customer changes the invoice that names it: its preview is derived again.
      void cache.invalidateQueries({ queryKey: keys.previews(company) });
      // The API's advisories: another customer has this partita IVA, or a text was adapted to the file's characters.
      onSaved(saved, (saved.warnings ?? []).map(warning => warning.message));
    } catch (error) {
      const items = error instanceof V1ProblemError ? error.problem.errors ?? [] : [];
      const byField = Object.fromEntries(items.flatMap(item => { const field = fieldOf(item.pointer); return field ? [[field, item.detail]] : []; }));
      setServer(byField);
      setOthers(items.filter(item => !fieldOf(item.pointer)).map(item => item.detail));
      setFailure(Object.keys(byField).length ? t('onboarding.f.errors.summary') : errorMessage(error, i18n));
      if (Object.keys(byField).length) focusFirstError();
      setBusy(false);
    }
  }
  const types = TYPES.map(value => ({ value, label: t(`customers.types.${value}.label`), description: t(`customers.types.${value}.description`) }));
  const input = (field: Field, optional?: boolean): ReactNode => {
    const hint = field === 'vat_number' ? t('customers.hints.vatNumber') : field === 'tax_code' ? t(form.type === 'it_entity' ? 'customers.hints.taxCodeEntity' : 'customers.hints.taxCode')
      : field === 'country' ? t('customers.hints.country') : field === 'recipient_code' ? t('customers.hints.recipientCode') : field === 'email' ? t(live ? 'direct.email' : 'customers.hints.email') : optional ? t('onboarding.f.optional') : undefined;
    const upper = ['vat_number', 'tax_code', 'country', 'province', 'recipient_code', 'tax_id'].includes(field);
    return <TextField key={field} name={field} readOnly={fixedIdentity && ['name', 'vat_number', 'tax_code'].includes(field)} label={t(LABELS[field])} hint={hint} value={form[field]} onChange={event => set(field, event.target.value)} error={shown(field)}
      autoComplete="off" spellCheck={upper ? false : undefined} autoCapitalize={upper ? 'characters' : undefined} inputMode={field === 'vat_number' || field === 'postal_code' ? 'numeric' : field === 'email' || field === 'pec' ? 'email' : undefined}
      type={field === 'email' || field === 'pec' ? 'email' : 'text'} className={field === 'street' || field === 'name' ? 'wide' : undefined} />;
  };
  const visible = fieldsOf(form);
  const Heading = inline ? 'h3' : 'h2';
  return <form ref={ref} noValidate className="customer-form" inert={busy || undefined} aria-busy={busy} aria-labelledby={`${id}-title`} onSubmit={event => void save(event)}>
    <Heading id={`${id}-title`} ref={heading} tabIndex={-1}>{fixedIdentity ? t('historical.recipient') : customer ? t('customers.form.editTitle', { name: customerName(customer) }) : t('customers.form.newTitle')}</Heading>
    {submitted && (Object.keys(local).length > 0 || failure) && <div className="form-summary" role="alert"><p>{failure || t('onboarding.f.errors.summary')}</p>{others.length > 0 && <ul>{others.map((item, index) => <li key={index}>{item}</li>)}</ul>}</div>}
    {!fixedIdentity && !customer && <ChoiceField name="customer_type" legend={t('customers.form.typeLegend')} value={form.type} options={types} onChange={value => set('type', value)} error={shown('type')} />}
    {form.type && <>
      <div className="field-grid">
        {visible.filter(item => !['street', 'street_number', 'postal_code', 'city', 'province', 'recipient_code', 'pec', 'email'].includes(item.field)).map(item => input(item.field, item.optional))}
      </div>
      {!fixedIdentity && form.type === 'it_business' && <div className="vies">
        <Button type="button" variant="outline" size="sm" disabled={vies.busy || !validatePartitaIva(italianVat(form.vat_number)).valid} onClick={() => void lookup()}>{vies.busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Search data-icon="inline-start" aria-hidden="true" />}{t('customers.vies.button')}</Button>
        <p className="field-hint" role="status">{vies.text}</p>
      </div>}
      <fieldset className="address-fields">
        <legend>{t('customers.form.address')}</legend>
        <div className="field-grid">{visible.filter(item => ['street', 'street_number', 'postal_code', 'city', 'province'].includes(item.field)).map(item => input(item.field, item.optional))}</div>
      </fieldset>
      {(form.type === 'it_business' || form.type === 'it_entity') && <>
        <ChoiceField name="delivery" legend={t('customers.delivery.legend')} value={form.delivery} onChange={value => set('delivery', value)} error={shown('delivery')}
          options={(['recipient_code', 'pec', 'none'] as const).map(value => ({ value, label: t(`customers.delivery.${value}`), description: t(`customers.delivery.${value}Hint`) }))} />
        {visible.filter(item => item.field === 'recipient_code' || item.field === 'pec').map(item => input(item.field))}
        <Why summary={t('onboarding.why')} context={t('customers.delivery.legend')}><p>{t('customers.delivery.why')}</p>{!live && <p>{t('customers.delivery.test')}</p>}</Why>
      </>}
      {form.type === 'it_individual' && <p className="field-hint">{t('customers.delivery.individual')}</p>}
      {!italian(form.type) && <p className="field-hint">{t('customers.delivery.foreign')}</p>}
      {input('email', true)}
      {!live && !onRecipient && <ApiSnippet method={customer ? 'PATCH' : 'POST'} path={customer ? `/v1/customers/${customer.id}` : '/v1/customers'} body={requestOf(form, customer !== undefined)} company={company} />}
    </>}
    <div className="onboarding-actions">
      <Button type="button" variant="outline" onClick={onCancel}>{t('common.cancel')}</Button>
      <Button type="submit" disabled={busy} aria-describedby={describedBy}>{busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Check data-icon="inline-start" aria-hidden="true" />}{t(onRecipient ? (forQuote ? 'quote.use' : 'access.useRecipient') : customer ? 'customers.form.update' : 'customers.form.create')}</Button>
    </div>
  </form>;
}

/** The type, identifier and channel of a customer in one line. */
function CustomerLine({ customer }: { customer: Customer }) {
  const { t } = useI18n();
  const source = customer as unknown as { vat_number?: string; tax_code?: string; tax_id?: string; country?: string; delivery?: { recipient_code?: string; pec?: string } };
  const id = source.vat_number ? `${t('customers.short.vat')} ${source.vat_number}` : source.tax_code ? `${t('customers.short.taxCode')} ${source.tax_code}` : source.tax_id ? `${source.country ?? ''} ${source.tax_id}`.trim() : source.country ?? '';
  const channel = source.delivery?.recipient_code ? `${t('customers.short.recipientCode')} ${source.delivery.recipient_code}` : source.delivery?.pec ? `${t('customers.short.pec')} ${source.delivery.pec}` : '';
  const type = (TYPES as readonly string[]).includes(customer.type) ? t(`customers.types.${customer.type as Type}.label`) : customer.type;
  return <span className="customer-line">{[type, id, channel].filter(Boolean).join(' · ')}</span>;
}

function useCustomers(company: string, q: string, limit: number, enabled: boolean) {
  const { keys, api, check } = useBilling(company);
  const name = q.trim();
  const [query, setQuery] = useState(name);
  useEffect(() => { const timer = setTimeout(() => setQuery(name), 250); return () => clearTimeout(timer); }, [name]);
  const pages = usePages(name);
  const waiting = name !== query;
  const params = { limit, cursor: pages.cursor, q: query || undefined };
  const list = useQuery({
    queryKey: [...keys.customers(company), params], enabled: enabled && !waiting,
    queryFn: async () => {
      const result = await unwrap(api.GET('/v1/customers', { params: { query: params } }));
      result.data.forEach(check);
      return result;
    },
  });
  return { list, pages, waiting };
}

export function CustomersPage({ company, writable }: { company: string; writable: boolean }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Customer | 'new'>();
  const [saved, setSaved] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { markUnsaved(dirty); return () => markUnsaved(false); }, [dirty]);
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty && !window.confirm(t('invoices.editor.leave')), enableBeforeUnload: () => dirty });
  const { list, pages, waiting } = useCustomers(company, q, 25, !editing);
  const title = t('customers.title');
  // The form closed: the focus goes back to "Nuovo cliente", where the next action starts.
  const create = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  useEffect(() => { if (!editing && closed.current) create.current?.focus(); closed.current = editing !== undefined; }, [editing]);
  return <div className="invoice-page">
    <div className="page-heading"><PageTitle text={title}>{title}</PageTitle>{writable && !editing && <Button ref={create} onClick={() => { setEditing('new'); setSaved(''); }}><Plus data-icon="inline-start" aria-hidden="true" />{t('customers.new')}</Button>}</div>
    <p className="onboarding-lead">{t('customers.lead')}</p>
    <p role="status" className="form-status-text">{saved}</p>
    {editing && <CustomerForm onDirty={setDirty} key={editing === 'new' ? 'new' : editing.id} company={company} customer={editing === 'new' ? undefined : editing} onCancel={() => setEditing(undefined)} onSaved={(customer, notes) => { setEditing(undefined); setQ(''); pages.reset(); setSaved([t('customers.saved', { name: customerName(customer) }), ...notes].join(' ')); }} />}
    {!editing && <>
      <TextField label={t('customers.search')} type="search" value={q} onChange={event => setQ(event.target.value)} autoComplete="off" />
      <div ref={pages.top} tabIndex={-1} aria-busy={waiting || list.isFetching} className="list-results">
        {waiting || list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
          : list.data.data.length ? <ul className="customer-list">{list.data.data.map(customer =>
            <li key={customer.id}><UserRound size={18} aria-hidden="true" /><div><strong>{customerName(customer)}</strong><CustomerLine customer={customer} /></div>
              {writable && (TYPES as readonly string[]).includes(customer.type) && <Button variant="outline" size="sm" onClick={() => { setEditing(customer); setSaved(''); }}>{t('customers.edit')}<span className="sr-only"> {customerName(customer)}</span></Button>}
            </li>)}</ul>
            : <p className="field-hint" role="status">{q.trim() ? t('customers.none', { q: q.trim() }) : t('customers.empty')}</p>}
        {!waiting && <Pager pages={pages} next={list.data?.next_cursor} />}
      </div>
    </>}
  </div>;
}

/**
 * The editor's smart customer field: search by name, or paste a partita IVA or codice fiscale to create one inline
 * (VIES fills the name). The choice is a list of buttons, announced by count, so it works by keyboard and screen reader.
 */
export function CustomerPicker({ company, chosen, onChoose, error, onDirty, forQuote, businessOnly }: { company: string; businessOnly?: boolean; forQuote?: boolean; chosen?: { id?: string; name: string }; onChoose: (customer?: Customer | CustomerRequest) => void; error?: string; onDirty?: (dirty: boolean) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const { customers, editCustomers: canEdit } = useRights();
  // A new prospect in a quote stays on the offer. Changing the directory is a separate task.
  const editCustomers = canEdit && !forQuote && !businessOnly;
  const { keys, api, customerAt } = useBilling(company);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const pasted = businessOnly ? undefined : prefillOf(q).type;
  const { list, pages, waiting } = useCustomers(company, pasted ? '' : q, 8, customers && !chosen && !creating && !pasted);
  const saved = useQuery({ queryKey: keys.customer(company, chosen?.id ?? ''), queryFn: async () => customerAt(await unwrap(api.GET('/v1/customers/{id}', { params: { path: { id: chosen!.id! } } })), chosen!.id!), enabled: editing && chosen?.id !== undefined });
  // The view changes (chosen, searching, creating, editing): the focus moves to the control that continues from it.
  const root = useRef<HTMLDivElement>(null);
  const view = chosen ? (editing ? 'editing' : 'chosen') : creating ? 'creating' : 'search';
  const previous = useRef(view);
  useEffect(() => {
    if (previous.current === view) return;
    previous.current = view;
    if (view === 'chosen') root.current?.querySelector<HTMLElement>('.chosen-customer button')?.focus();
    if (view === 'search') root.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, [view]);
  const done = (customer: Customer, warnings: string[]) => { setCreating(false); setEditing(false); setNotes(warnings); onChoose(customer); };
  // An open customer form holds the editor's customer error (a new one: save it first; a saved one: the API's
  // reason): its submit names the error and is what clears it (UX-11).
  const pending = (text: string) => (error ? <p id="chosen-customer-error" className="field-error">{text}</p> : null);
  const describedBy = error ? 'chosen-customer-error' : undefined;
  if (chosen && editing) return <div ref={root} data-invalid={error ? true : undefined}>{pending(error ?? '')}{saved.data ? <CustomerForm inline company={company} customer={saved.data} onCancel={() => setEditing(false)} onSaved={done} describedBy={describedBy} onDirty={onDirty} />
    : saved.error ? <Failure error={saved.error} retry={() => void saved.refetch()} /> : <Pending />}</div>;
  if (chosen) return <div ref={root}><div className="chosen-customer" data-invalid={error ? true : undefined}>
    <p><span className="field-label">{t('invoices.editor.customer.label')}</span> <strong>{chosen.name}</strong></p>
    <Button type="button" variant="outline" size="sm" aria-describedby={error ? 'chosen-customer-error' : undefined} onClick={() => { setNotes([]); onChoose(undefined); }}>{t('invoices.editor.customer.change')}<span className="sr-only"> {chosen.name}</span></Button>
    {editCustomers && chosen.id && <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(true)}><PencilLine data-icon="inline-start" aria-hidden="true" />{t('invoices.editor.customer.edit')}<span className="sr-only"> {chosen.name}</span></Button>}
    {error && <p id="chosen-customer-error" className="field-error">{error}</p>}
    {notes.length > 0 && <p className="field-hint">{notes.join(' ')}</p>}
  </div></div>;
  if (creating) return <div ref={root} data-invalid={error ? true : undefined}>
    {!editCustomers && <p className="field-hint">{t(forQuote ? 'quote.inline' : 'access.inlineOnly')}</p>}
    {pending(forQuote ? '' : t('invoices.editor.customer.saveFirst'))}
    <CustomerForm inline company={company} forQuote={forQuote} prefill={prefillOf(q)} onCancel={() => setCreating(false)} onSaved={done} describedBy={describedBy} onDirty={onDirty}
      onRecipient={editCustomers ? undefined : party => { setCreating(false); onChoose(party); }} />
  </div>;
  if (!customers) return <div className="customer-picker" ref={root} data-invalid={error ? true : undefined}>
    <p className="field-hint">{t(forQuote ? 'quote.inline' : 'access.inlineOnly')}</p>
    <Button type="button" variant="outline" aria-describedby={describedBy} onClick={() => setCreating(true)}>{t('access.enterRecipient')}</Button>
    {pending(error ?? '')}
  </div>;
  const shown = waiting ? [] : (list.data?.data ?? []).filter(row => !businessOnly || row.type === 'it_business');
  return <div className="customer-picker" ref={root}>
    <TextField name="customer" type="search" label={t('invoices.editor.customer.label')} hint={t(businessOnly ? 'shipment.customerHint' : 'invoices.editor.customer.hint')} value={q} onChange={event => setQ(event.target.value)} error={error} autoComplete="off" />
    <p role="status" className="field-hint">{!pasted && (waiting || list.isFetching) ? t('invoices.editor.customer.searching') : pasted ? t(pasted === 'it_business' ? 'invoices.editor.customer.pastedVat' : pasted === 'it_entity' ? 'invoices.editor.customer.pastedEntity' : 'invoices.editor.customer.pastedTaxCode') : t('invoices.editor.customer.found', { count: shown.length })}</p>
    <div ref={pages.top} tabIndex={-1} className="list-results">
    {!pasted && list.error && <Failure error={list.error} retry={() => void list.refetch()} />}
    {!pasted && shown.length > 0 && <ul className="customer-results" aria-label={t('invoices.editor.customer.results')}>{shown.map(customer => <li key={customer.id}>
      <Button type="button" variant="ghost" onClick={() => onChoose(customer)}><span><strong>{customerName(customer)}</strong><CustomerLine customer={customer} /></span><span className="sr-only">{t('invoices.editor.customer.choose')}</span></Button>
    </li>)}</ul>}
    {!pasted && !waiting && <Pager pages={pages} next={list.data?.next_cursor} />}
    </div>
    {!businessOnly && <p><Button type="button" variant="outline" onClick={() => setCreating(true)}><Plus data-icon="inline-start" aria-hidden="true" />{!editCustomers ? t('access.enterRecipient') : q.trim() ? t('invoices.editor.customer.createFrom', { text: q.trim() }) : t('customers.new')}</Button></p>}
  </div>;
}
