/**
 * The invoice editor (plan §2.1.4 "Invoice editor", UX-11; PR-40): mobile first, a single column with an "Anteprima"
 * step; on a wide screen the form and the live preview side by side, with the checks. The regime comes from the
 * profile, so a forfettario never sees a VAT field. A draft is saved on the server (`POST`, then `PATCH` with
 * `If-Match`); finalizing asks first, because a numbered invoice must then be sent.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, LoaderCircle, Plus, Save, Stamp, Trash2 } from 'lucide-react';
import type { Operator } from './commercial-workspace';
import { DeliveryOrigin } from './delivery-origin';
import { RecurrenceOrigin } from './recurrence-origin';
import { QuoteOrigin } from './quote-origin';
import { markUnsaved } from '@/api';
import { useBilling } from './billing';
import { unwrap, V1ProblemError, type Problem } from '@/api/v1-client';
import { errorMessage, useI18n, type MessageKey } from '@/i18n';
import { Badge } from '@/components/ui/badge';
import { isCompany } from '../onboarding/company-model';
import { useRights } from '../access/rights';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { TextField, useFocusFirstError, Why } from '@/components/form-fields';
import { PdfDownload } from './download';
import { ApiSnippet } from './api-snippet';
import { CalculatePrice } from './calculate-price';
import { Catalogue, SaveLine } from './catalogue';
import { CustomerPicker, customerName } from './customers';
import { HistoricalPanel } from './historical-credit-panel';
import { bodyOf, copyOf, draftOf, METHODS, emptyDraft, ifMatch, incomplete, invoiceChoices, type InvoiceChoices, newLine, type EditorDraft, type Invoice, type LineDraft, type Preview, type Validation } from './model';
import { AmountField, euro, fromValue, type Amount } from './money';
import { SdiErrors, TestBadge } from './invoice-page';
import { FileCheck, LivePreview } from './preview';
import { Failure, PageTitle, Pending } from './routes';
import { useInvoiceSeries } from './series-query';
import { docLabel, needsForeignVat, regimeLabel, vatErrors, type TaxField } from './vat-model';
import { DiscardInvoice } from './discard';
import { DirectConfirm } from './direct-confirm';
import { FinalizeDialog } from './send';

const QuoteSave = lazy(() => import('./quote-save'));
const DocumentFields = lazy(() => import('./vat-fields').then(module => ({ default: module.DocumentFields })));
const VatFields = lazy(() => import('./vat-fields').then(module => ({ default: module.VatFields })));
const DutyFields = lazy(() => import('./vat-fields').then(module => ({ default: module.DutyFields })));

type FieldId = TaxField | 'customer' | 'date' | 'dueDate' | 'notes' | `${string}:${'description' | 'quantity' | 'price'}`;

const amountError = (amount: Amount, kind: 'price' | 'quantity'): MessageKey | undefined =>
  amount.value ? undefined : amount.problem === 'empty' ? (kind === 'price' ? 'invoices.editor.errors.priceEmpty' : undefined) : `invoices.editor.errors.${kind}.${amount.problem ?? 'invalid'}`;
/** What the browser can tell: a customer, and on every line a description and a price it can read. */
function errorsOf(draft: EditorDraft): Partial<Record<FieldId, MessageKey>> {
  const errors: Partial<Record<FieldId, MessageKey>> = {};
  if (!draft.customer) errors.customer = 'invoices.editor.errors.customer';
  for (const line of draft.lines) {
    if (!line.description.trim()) errors[`${line.key}:description`] = 'invoices.editor.errors.description';
    const quantity = line.quantity.text.trim() ? amountError(line.quantity, 'quantity') : undefined;
    if (quantity) errors[`${line.key}:quantity`] = quantity;
    const price = amountError(line.price, 'price');
    if (price) errors[`${line.key}:price`] = price;
  }
  return errors;
}
/** The API's pointer as the form's field: `/lines/0/unit_price` is the first line's price. */
function fieldOf(pointer: string | undefined, draft: EditorDraft): FieldId | undefined {
  const [first, index, member, detail] = (pointer ?? '').split('/').filter(Boolean);
  if (first === 'customer') return 'customer';
  if (first === 'date') return 'date';
  if (first === 'series') return 'series';
  if (first === 'document_type') return 'document';
  if (first === 'operation_regime') return 'operation';
  if (first === 'overrides' && index === 'stamp_duty') return member === 'applies' ? 'duty' : 'recharge';
  if (first === 'payment' && index === 'due_date') return 'dueDate';
  if (first === 'notes') return 'notes';
  const line = first === 'lines' ? draft.lines[Number(index)] : undefined;
  if (!line) return undefined;
  if (member === 'vat') return `${line.key}:${detail === 'nature' ? 'nature' : detail === 'legal_reference' ? 'reference' : 'vat'}`;
  return member === 'description' ? `${line.key}:description` : member === 'quantity' ? `${line.key}:quantity` : member === 'unit_price' || member === undefined ? `${line.key}:price` : undefined;
}

/** `onCreated`: the new draft's ID, before the page moves to it (the same editor carries on). */
export function Editor({ company, invoice, source, onCreated, quote }: { company: string; quote?: Operator; invoice?: Invoice; source?: Invoice; onCreated?: (id: string) => void }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const navigate = useNavigate();
  const cache = useQueryClient();
  const rights = useRights();
  const { keys, api, live, session, check, invoiceAt } = useBilling(company);
  const profile = useQuery({
    queryKey: keys.profile(company), enabled: rights.profile && !live,
    queryFn: async () => check(await unwrap(api.GET('/v1/company/profile'))), staleTime: 60_000,
  });
  const fiscal = rights.profile ? (session?.opened.fiscal ?? profile.data)?.profile : undefined;
  const profileReady = !rights.profile || !!fiscal;
  const accounts = fiscal?.bank_accounts ?? [];
  const iban = (accounts.find(account => account.default) ?? accounts[0])?.iban;
  // The regime decides the VAT controls: none until it is known (the profile, or the stored draft's).
  const [draft, setDraft] = useState<EditorDraft>(() => (invoice ? draftOf(invoice, locale) : source ? copyOf(source, locale) : emptyDraft(locale)));
  const choices = invoiceChoices(draft);
  // A scoped drafter can learn the ordinary regime from a successful preview without reading the whole profile.
  const [ordinaryPreview, setOrdinaryPreview] = useState(false);
  const [foreignVatRequired, setForeignVatRequired] = useState(false);
  const regime = choices.operation || fiscal?.tax_regime || invoice?.tax_regime || (ordinaryPreview ? 'RF01' : undefined);
  const note = invoice?.type === 'credit_note' || invoice?.type === 'debit_note';
  const delivery = !!invoice?.origin_deliveries;
  const corporate = fiscal ? isCompany(fiscal) : regime === 'RF01' || !!choices.operation;
  const enabled = fiscal ? fiscal.ordinario?.additional_tax_regimes ?? [] : undefined;
  const forfettario = regime === 'RF19';
  const recharge = fiscal?.forfettario?.inps_recharge?.enabled === true;
  const absorbStamp = fiscal?.forfettario?.stamp_duty_policy === 'absorb';
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The version the form was read at (If-Match), and what it last saved: a newer version is someone else's change.
  const ordinary = corporate && !choices.operation && !note;
  const hasRegister = !quote && corporate && rights.invoices;
  const register = useInvoiceSeries(company, draft.date, choices.series, hasRegister);
  const nextNumber = invoice?.number ?? register.selected?.next_number ?? undefined;
  const registerReady = !hasRegister || !!invoice?.number || (register.series.isSuccess && register.series.fetchStatus === 'idle' && !!nextNumber);
  const [creationKey] = useState(() => crypto.randomUUID());
  const [base, setBase] = useState(invoice?.version);
  const [clean, setClean] = useState(() => JSON.stringify(bodyOf(draft)));
  const dirty = useRef(false);
  // A customer form open inside the editor counts too: leaving drops what was typed there.
  const [offerDirty, setOfferDirty] = useState(false);
  const [customerDirty, setCustomerDirty] = useState(false);
  // Invalid typed amounts vanish from the canonical request. Preserve the leave warning even if
  // the user has only typed an unfinished price into an otherwise untouched form.
  dirty.current = offerDirty || customerDirty || JSON.stringify(bodyOf(draft)) !== clean ||
    draft.lines.some(line => [line.price, line.quantity].some(amount => !amount.value && amount.text.trim() !== ''));
  const leaving = useRef(false);
  // Only a change of page asks (not the skip link's #fragment); sign-out asks through the same flag.
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty.current && !leaving.current && !window.confirm(t('invoices.editor.leave')), enableBeforeUnload: () => dirty.current });
  useEffect(() => { markUnsaved(dirty.current); });
  useEffect(() => () => markUnsaved(false), []);
  // What the preview showed: the total finalize checks (`expected_total`), and whether the document can go to SdI.
  const [shownPreview, setShownPreview] = useState<Preview>();
  const onPreview = useCallback((value?: Preview, problem?: Problem) => {
    setShownPreview(value);
    if (rights.profile) return;
    if (value) {
      setOrdinaryPreview(value.tax_regime === 'RF01');
      setForeignVatRequired(false);
    } else if (draft.customerType === 'foreign_business' && needsForeignVat(problem)) setForeignVatRequired(true);
  }, [rights.profile, draft.customerType]);
  const blocked = shownPreview?.sdi_blocked === true;
  const [step, setStep] = useState<'edit' | 'preview'>('edit');
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<Set<FieldId>>(() => new Set());
  const [server, setServer] = useState<Partial<Record<FieldId, string>>>({});
  const [failure, setFailure] = useState<{ text: string; items: string[] }>();
  const [busy, setBusy] = useState<'save' | 'finalize' | 'quote'>();
  const [notice, setNotice] = useState('');
  const [finalizing, setFinalizing] = useState<{ invoice: Invoice; preview?: Preview; next?: string }>();
  const [checked, setChecked] = useState<{ key: string; result: Validation }>();
  // Not a <form>: the customer form opens inside it, and forms do not nest.
  const { form, focusFirstError } = useFocusFirstError<HTMLElement>();
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const editTitle = useRef<HTMLHeadingElement>(null);
  const addLine = useRef<HTMLButtonElement>(null);
  // A language switch writes the amounts again in the new format, so they keep their meaning.
  const shownLocale = useRef(locale);
  useEffect(() => {
    if (shownLocale.current === locale) return;
    shownLocale.current = locale;
    setDraft(current => ({ ...current, lines: current.lines.map(line => ({ ...line, price: line.price.value ? fromValue(line.price.value, locale, 'price') : line.price, quantity: line.quantity.value ? fromValue(line.quantity.value, locale, 'quantity') : line.quantity })) }));
  }, [locale]);
  // A corrected rejection keeps its number and date (Circ. AdE 13/E/2018 §1.6): the API refuses another date.
  const held = invoice !== undefined && invoice.number !== null && invoice.sdi !== null;
  // Sent before: rejected by SdI (it has an SdI identifier), or the file never arrived (a transmission failure).
  const rejected = held && invoice.sdi?.sdi_id != null;
  const abroad = draft.customerType === 'foreign_business';
  // Show only the missing VAT fields until a successful preview confirms the regime.
  const showVat = regime ? !forfettario : !rights.profile && abroad && foreignVatRequired;
  // Anything an API-written draft holds beyond a plain invoice: the preview and finalize use it as stored.
  const apiSettings = Object.entries(draft.extra).some(([key, value]) => {
    if (delivery && (key === 'document_type' || (key === 'references' && Object.keys(value ?? {}).every(name => name === 'delivery_notes')))) return false;
    if (['type', 'client_reference_id', 'related_document', 'operation_regime'].includes(key)) return false;
    if (corporate && (key === 'series' || (key === 'document_type' && value !== 'TD24'))) return false;
    return !(typeof value === 'object' && value !== null && Object.keys(value).length === 0);
  });
  const elsewhere = invoice !== undefined && base !== undefined && invoice.version !== base;
  const errors: Partial<Record<FieldId, MessageKey>> = { ...errorsOf(draft), ...(showVat ? vatErrors(draft, enabled) : {}) };
  const shown = (id: FieldId) => server[id] ?? ((submitted || touched.has(id)) && errors[id] ? t(errors[id]!) : undefined);
  const leave = (id: FieldId) => () => setTouched(current => new Set(current).add(id));
  const clear = (id: FieldId) => setServer(current => { if (!(id in current)) return current; const next = { ...current }; delete next[id]; return next; });
  // A saved customer can change without changing its ID. Other edits invalidate the file by request content.
  const [catalogueVersion, setCatalogueVersion] = useState(0);
  const [revision, setRevision] = useState(0);
  const change = (update: (draft: EditorDraft) => EditorDraft, id?: FieldId) => {
    setDraft(update); setNotice('');
    if (id === 'customer') { setRevision(value => value + 1); setForeignVatRequired(false); }
    if (id) clear(id);
  };
  const setLine = (key: string, update: Partial<LineDraft>, id: FieldId) => change(current => ({ ...current, lines: current.lines.map(line => (line.key === key ? { ...line, ...update } : line)) }), id);
  function choose(changes: Partial<InvoiceChoices>) {
    change(current => ({ ...current, choices: { ...current.choices, ...changes } }));
    for (const key of Object.keys(changes)) clear(key as TaxField);
  }
  function insertLine(line: LineDraft, replaceEmpty = false) {
    // Replace only the untouched initial line, never a line in which the user already changed a field.
    change(current => {
      const first = current.lines[0]!;
      const blank = replaceEmpty && current.lines.length === 1 && !first.description && !first.price.text && !first.vat
        && first.quantity.text === '1' && !Object.keys(first.source).length;
      return { ...current, lines: blank ? [line] : [...current.lines, line] };
    });
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[name="${line.key}:description"]`)?.focus());
  }
  const ready = profileReady && !incomplete(draft) && Object.keys(errors).length === 0;
  // A restricted drafter can use an invoice's own snapshot. Never query the address book or
  // detach a previously linked customer when editing another field.
  const keepLink = invoice && (note || (!rights.customers && typeof draft.customer === 'string'));
  const staleBuyer = keepLink && !note && corporate && invoice?.derivation_stale;
  const body = bodyOf(keepLink ? { ...draft, customer: invoice.customer_details } : draft, { iban });
  // Formatting the amount on blur must not replace the file-check button between pointerdown and click.
  const checkKey = JSON.stringify([revision, body, locale]);
  const validation = checked?.key === checkKey ? checked.result : undefined;
  const account = draft.iban || iban;

  function reload() {
    if (!invoice) return;
    const fresh = draftOf(invoice, locale);
    setDraft(fresh); setBase(invoice.version); setClean(JSON.stringify(bodyOf(fresh))); setServer({}); setFailure(undefined);
    setChecked(undefined); setRevision(value => value + 1);
    requestAnimationFrame(() => editTitle.current?.focus());
  }
  function refused(error: unknown) {
    // Changed elsewhere since it was read: read it again, and offer to load it.
    if (error instanceof V1ProblemError && error.status === 412 && invoice) void cache.invalidateQueries({ queryKey: keys.invoice(company, invoice.id), exact: true });
    const items = error instanceof V1ProblemError ? error.problem.errors ?? [] : [];
    const byField: Partial<Record<FieldId, string>> = {};
    const rest: string[] = [];
    for (const item of items) { const field = fieldOf(item.pointer, draft); if (field && !byField[field]) byField[field] = item.detail; else rest.push(item.detail); }
    setServer(byField);
    const lost = error instanceof V1ProblemError && (error.status === 0 || error.status >= 500);
    if (lost) {
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      if (invoice) void cache.invalidateQueries({ queryKey: keys.invoice(company, invoice.id), exact: true });
      else rest.push(t('invoices.editor.checkDrafts'));
    }
    setFailure({ text: errorMessage(error, i18n), items: rest });
    if (Object.keys(byField).length) { setStep('edit'); focusFirstError(); }
  }
  /** Checks the form, then saves the draft; the new draft's page replaces /fatture/nuova (the same editor). */
  async function save(kind: 'save' | 'finalize' = 'save'): Promise<Invoice | undefined> {
    setSubmitted(true); setFailure(undefined); setNotice('');
    if (!registerReady || Object.keys(errors).length) { setStep('edit'); focusFirstError(); return undefined; }
    setBusy(kind);
    try {
      const sent = JSON.stringify(bodyOf(draft));
      const patch = bodyOf(draft, { patch: true, iban });
      const saved = invoice
        ? await unwrap(api.PATCH('/v1/invoices/{id}', { params: { path: { id: invoice.id }, header: ifMatch(base ?? invoice.version) }, body: (keepLink ? { ...patch, customer: undefined } : patch) as never }))
        : await unwrap(api.POST('/v1/invoices', { params: { header: { 'Idempotency-Key': creationKey } }, body }));
      if (!mounted.current) return;
      invoiceAt(saved, invoice?.id ?? saved.id);
      setBase(saved.version); setClean(sent); dirty.current = false;
      if (keepLink && !note) setDraft(current => ({ ...current, customerName: customerName(saved.customer_details), customerType: saved.customer_details.type }));
      cache.setQueryData(keys.invoice(company, saved.id), saved);
      void cache.invalidateQueries({ queryKey: keys.lists(company) });
      setNotice(t('invoices.editor.saved'));
      if (!invoice) { onCreated?.(saved.id); leaving.current = true; void navigate({ to: live ? '/reale/fatture/$id' : '/fatture/$id', state: { workspaceCompany: company }, params: { id: saved.id }, replace: true }).finally(() => { leaving.current = false; }); }
      return saved;
    } catch (error) { refused(error); return undefined; }
    finally { setBusy(undefined); }
  }
  function toPreview() {
    setSubmitted(true);
    if (Object.keys(errors).length) { focusFirstError(); return; }
    setStep('preview');
    requestAnimationFrame(() => previewTitle.current?.focus());
  }

  const title = quote ? t('quote.create') : note ? [t(docLabel(invoice.document_type)), invoice.number].filter(Boolean).join(' · ') : invoice ? (invoice.number ? t(rejected ? 'invoices.editor.titleNumbered' : 'invoices.editor.titleReopened', { number: invoice.number }) : t('invoices.editor.titleDraft')) : t('invoices.editor.titleNew');
  const lineLabel = (index: number) => t('invoices.editor.line.legend', { number: index + 1 });
  const chips = regime === undefined || choices.operation ? [] : forfettario ? (['rf19', 'noVat', 'stamp', ...(recharge ? ['inps' as const] : [])] as const) : (['rf01'] as const);
  return <div className="editor" data-step={step}>
    <div className="page-heading">
      <PageTitle text={title}>{title}</PageTitle>
      <span className="status-badges"><Badge variant="outline">{t(quote ? 'quote.commercial' : 'invoices.status.draft')}</Badge>{!live && <TestBadge />}</span>
      {invoice && !dirty.current && !busy && !elsewhere && !invoice.derivation_stale && <PdfDownload company={company} invoice={invoice} />}
    </div>
    {invoice?.origin_deliveries && <DeliveryOrigin company={company} invoice={invoice} />}
    {invoice?.origin_recurrence && <RecurrenceOrigin company={company} invoice={invoice} />}
    {invoice?.origin_quote && <QuoteOrigin company={company} invoice={invoice} />}
    {quote && <p className="field-hint">{t('quote.intro')}</p>}
    {chips.length > 0 && <div className="regime">
      <ul className="chips" aria-label={t('invoices.editor.regime.label')}>{chips.map(chip => <li key={chip}>{t(`invoices.editor.regime.${chip}`)}</li>)}</ul>
      <Why summary={t('invoices.editor.regime.why')}><ul>{chips.map(chip => <li key={chip}>{t(chip === 'stamp' && absorbStamp ? 'invoices.editor.regime.explain.stampAbsorbed' : `invoices.editor.regime.explain.${chip}`)}</li>)}</ul></Why>
    </div>}
    {choices.operation && <div className="regime"><ul className="chips"><li>{t(regimeLabel(choices.operation))}</li></ul></div>}
    {source && !invoice && <p className="next-step" role="status">{t('invoices.tools.copied')}</p>}
    {rights.profile && !live && profile.error && <Failure error={profile.error} retry={() => void profile.refetch()} />}
    {invoice?.sdi && invoice.sdi.errors.length > 0 && <section className="next-step" aria-labelledby="sdi-fix-title"><h2 id="sdi-fix-title">{t(live ? 'invoices.editor.toFix' : 'invoices.editor.toFixTest')}</h2><SdiErrors errors={invoice.sdi.errors} /></section>}
    {apiSettings && <p className="field-hint">{t('invoices.editor.apiSettings')}</p>}
    {invoice?.derivation_stale && <p className="next-step" role="status">{t(staleBuyer ? 'srl.recheck.snapshot' : 'invoices.editor.stale')}</p>}
    {elsewhere && <div className="form-failure" role="alert"><p>{t('invoices.editor.changedElsewhere')}</p><Button type="button" variant="outline" size="sm" onClick={reload}>{t('invoices.editor.reload')}</Button></div>}
    <p role="status" className="form-status-text">{notice}</p>
    {failure && <div className="form-failure" role="alert"><p>{failure.text}</p>{failure.items.length > 0 && <ul>{failure.items.map((item, index) => <li key={index}>{item}</li>)}</ul>}</div>}
    <div className="editor-panes">
      <section ref={form} className="editor-form" aria-labelledby="editor-form-title" inert={busy !== undefined}>
        <h2 id="editor-form-title" ref={editTitle} tabIndex={-1}>{t(quote ? 'quote.details' : 'invoices.editor.formTitle')}</h2>
        {submitted && Object.keys(errors).length > 0 && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
        {delivery ? <div className="setup-tip delivery-locked">
          <strong>{draft.customerName}</strong>
          <p>{t('assignments.edit')}</p>
          {shown('customer') && <p className="field-error" role="alert">{shown('customer')}</p>}
        </div> : note ? <div className="setup-tip">
          <strong>{draft.customerName}</strong>
          {invoice.related_document && invoice.origin_invoice && <p><Link to={live ? '/reale/fatture/$id' : '/fatture/$id'} params={{ id: invoice.origin_invoice }} state={{ workspaceCompany: company }}>
            {t('srl.doc.original')} · {invoice.related_document.number} · {i18n.date(invoice.related_document.date, 'long')}
          </Link></p>}
          {invoice.origin_import && <>
            <p>{t('historical.origin')} · {invoice.related_document?.number} · {invoice.related_document?.date}</p>
            <HistoricalPanel company={company} source={invoice.origin_import.id} digest={invoice.origin_import.sha256} linked />
          </>}
          <p>{t('srl.doc.linkHint')}</p>
          {invoice.type === 'credit_note' && <p>{t('srl.doc.creditLimit')}</p>}
        </div> : <CustomerPicker company={company} forQuote={!!quote} chosen={draft.customer ? { id: typeof draft.customer === 'string' ? draft.customer : undefined, name: draft.customerName } : undefined} error={shown('customer')} onDirty={setCustomerDirty}
          onChoose={customer => change(current => ({ ...current, customer: customer && 'id' in customer ? customer.id : customer, customerName: customer ? customerName(customer) : '', customerType: customer?.type }), 'customer')} />}
        {hasRegister && <Suspense fallback={<Pending />}>
          <DocumentFields register={register} draft={draft} enabled={enabled} shown={shown} held={!!invoice?.number} note={note} choose={choose} />
        </Suspense>}
        {!delivery && <section className="editor-lines" aria-labelledby="lines-title">
          <h3 id="lines-title">{t('invoices.editor.lines')}</h3>
          {draft.lines.map((line, index) => <fieldset key={line.key} className="editor-line">
            <legend>{lineLabel(index)}</legend>
            <TextField className="wide" name={`${line.key}:description`} label={t('invoices.editor.line.description')} hint={index === 0 ? t('invoices.editor.line.descriptionHint') : undefined} value={line.description}
              onChange={event => setLine(line.key, { description: event.target.value }, `${line.key}:description`)} onBlur={leave(`${line.key}:description`)} error={shown(`${line.key}:description`)} autoComplete="off" />
            <AmountField kind="quantity" name={`${line.key}:quantity`} label={t('invoices.editor.line.quantity')} amount={line.quantity} onAmount={amount => setLine(line.key, { quantity: amount }, `${line.key}:quantity`)} onBlur={leave(`${line.key}:quantity`)} error={shown(`${line.key}:quantity`)} />
            <AmountField kind="price" name={`${line.key}:price`} label={t('invoices.editor.line.price')} hint={t('invoices.editor.line.priceHint')} amount={line.price} onAmount={amount => setLine(line.key, { price: amount }, `${line.key}:price`)} onBlur={leave(`${line.key}:price`)} error={shown(`${line.key}:price`)} />
            {showVat && abroad && index === 0 && <p className="field-hint wide">{t('invoices.editor.line.vatAbroad')}</p>}
            {showVat && <Suspense fallback={<Pending />}>
              <VatFields draft={draft} enabled={enabled} shown={shown} leave={leave} rate={fiscal?.ordinario?.vat_default_rate}
                line={line} update={(values, id) => setLine(line.key, values, id)} />
            </Suspense>}
            <div className="line-actions wide">
              {forfettario && draft.lines.length === 1 && fiscal && !customerDirty && draft.customer && line.description.trim()
                && !errors[`${line.key}:quantity`] && (!body.type || body.type === 'invoice') &&
                <CalculatePrice company={company} key={checkKey} body={body} apply={price => setLine(line.key, { price: fromValue(price, locale, 'price') }, `${line.key}:price`)} />}
              {rights.editProducts && (forfettario || (ordinary && !abroad && !errors[`${line.key}:nature`] && !errors[`${line.key}:reference`])) &&
                <SaveLine key={catalogueVersion} vat={ordinary ? body.lines[index]?.vat : undefined} company={company} line={line} label={lineLabel(index)} />}
              {draft.lines.length > 1 && <Button type="button" variant="ghost" size="sm" className="remove-line" onClick={() => { change(current => ({ ...current, lines: current.lines.filter(item => item.key !== line.key) })); addLine.current?.focus(); }}><Trash2 data-icon="inline-start" aria-hidden="true" />{t('invoices.editor.line.remove')}<span className="sr-only"> {lineLabel(index)}</span></Button>}
            </div>
          </fieldset>)}
          <div className="line-actions">
            <Button ref={addLine} type="button" variant="outline" onClick={() => insertLine(newLine(locale))}>
              <Plus data-icon="inline-start" aria-hidden="true" />{t('invoices.editor.line.add')}
            </Button>
            {rights.products && (forfettario || ordinary || !rights.profile) && <Catalogue company={company} ordinary={ordinary} insert={line => insertLine(line, true)} onChange={() => setCatalogueVersion(value => value + 1)} />}
          </div>
          {forfettario && <p className="field-hint">{t('invoices.editor.noVatHint')}</p>}
        </section>}
        {corporate && !delivery && !invoice?.origin_import && <Suspense fallback={<Pending />}><DutyFields draft={draft} enabled={enabled} shown={shown} choose={choose} /></Suspense>}
        <section className="field-grid" aria-label={t('invoices.editor.details')}>
          {!quote && <TextField type="date" name="date" label={t('invoices.editor.date')} hint={t(delivery ? 'assignments.date' : rejected ? 'invoices.editor.dateHeld' : held ? 'invoices.editor.dateHeldFailed' : 'invoices.editor.dateHint')} value={draft.date} readOnly={held || delivery}
            onChange={event => change(current => ({ ...current, date: event.target.value }), 'date')} error={shown('date')} />}
          {!invoice?.origin_import && <><div className="text-field"><label htmlFor="payment-method">{t('invoices.editor.payment.method')}</label>
            <NativeSelect id="payment-method" aria-describedby="payment-method-hint" value={draft.method} onChange={event => change(current => ({ ...current, method: event.target.value }))}>
              {METHODS.map(method => <NativeSelectOption key={method} value={method}>{t(`invoices.editor.payment.methods.${method}`)}</NativeSelectOption>)}
              {draft.method && !METHODS.some(method => method === draft.method) && <NativeSelectOption value={draft.method}>{draft.method}</NativeSelectOption>}
              <NativeSelectOption value="">{t('invoices.editor.payment.none')}</NativeSelectOption>
            </NativeSelect>
            <p id="payment-method-hint" className="field-hint">{quote ? t('quote.payment') : draft.method === 'MP05' ? (draft.iban ? t('invoices.editor.payment.ibanDraft', { iban: draft.iban }) : iban ? t('invoices.editor.payment.iban', { iban }) : t('invoices.editor.payment.noIban')) : t('invoices.editor.payment.hint')}</p>
          </div>
          <TextField type="date" name="dueDate" label={t('invoices.editor.payment.due')} hint={t(draft.method ? 'onboarding.f.optional' : 'invoices.editor.payment.dueNeedsMethod')} value={draft.method ? draft.dueDate : ''} disabled={!draft.method}
            onChange={event => change(current => ({ ...current, dueDate: event.target.value }), 'dueDate')} error={shown('dueDate')} />
          </>}
        </section>
        <div className="text-field" data-invalid={shown('notes') ? true : undefined}>
          <label htmlFor="invoice-notes">{t('invoices.editor.notes')}</label>
          <textarea id="invoice-notes" name="notes" className="notes-input" rows={3} value={draft.notes} aria-describedby={shown('notes') ? 'invoice-notes-hint invoice-notes-error' : 'invoice-notes-hint'} aria-invalid={shown('notes') ? true : undefined} onChange={event => change(current => ({ ...current, notes: event.target.value }), 'notes')} />
          <p id="invoice-notes-hint" className="field-hint">{t(quote ? 'quote.notes' : 'invoices.editor.notesHint')}</p>
          {shown('notes') && <p id="invoice-notes-error" className="field-error">{shown('notes')}</p>}
        </div>
        {!quote && !live && (invoice ? <ApiSnippet method="PATCH" path={`/v1/invoices/${invoice.id}`} headers={ifMatch(base ?? invoice.version)} body={bodyOf(keepLink ? { ...draft, customer: undefined } : draft, { patch: true, iban })} company={company} />
          : <ApiSnippet method="POST" path="/v1/invoices" headers={{ 'Idempotency-Key': creationKey }} body={body} company={company} />)}
        <div className="onboarding-actions">
          {!quote && <Button type="button" variant="outline" onClick={() => void save()} disabled={busy !== undefined || !profileReady || !registerReady || customerDirty}>{busy === 'save' ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Save data-icon="inline-start" aria-hidden="true" />}{t('invoices.editor.save')}</Button>}
          <Button type="button" className="only-narrow" onClick={toPreview}>{t('invoices.editor.toPreview')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button>
        </div>
        {!live && invoice && (!invoice.number || rights.issue) && <DiscardInvoice company={company} invoice={invoice} disabled={dirty.current || !!busy || elsewhere} />}
      </section>
      <section className="editor-preview" aria-labelledby="preview-title">
        <h2 id="preview-title" ref={previewTitle} tabIndex={-1}>{t('invoices.preview.title')}</h2>
        <p className="field-hint">{t(quote ? 'quote.explain' : 'invoices.preview.lead')}</p>
        <LivePreview quote={!!quote} company={company} body={body} ready={ready} validation={validation} onPreview={onPreview} />
        {quote && <Suspense fallback={<Pending />}><QuoteSave company={company} operator={quote}
          offer={body} preview={ready && !blocked && !customerDirty ? shownPreview : undefined}
          onDirty={setOfferDirty} onBusy={value => setBusy(value ? 'quote' : undefined)}
          onSaved={() => { dirty.current = false; leaving.current = true; markUnsaved(false); }} /></Suspense>}
        {!quote && ready && !blocked && <FileCheck company={company} key={checkKey} body={body} onChecked={result => setChecked({ key: checkKey, result })} />}
        <div className="onboarding-actions preview-actions">
          {!quote && shownPreview && <strong className="money"><span>{t('invoices.totals.payable')}</span>{euro(shownPreview.totals.amount_payable, locale)}</strong>}
          <Button type="button" variant="outline" className="only-narrow" onClick={() => { setStep('edit'); requestAnimationFrame(() => editTitle.current?.focus()); }}><ArrowLeft data-icon="inline-start" aria-hidden="true" />{t('invoices.editor.backToEdit')}</Button>
          {!quote && rights.issue && <Button type="button" onClick={() => void save('finalize').then(saved => { if (saved) setFinalizing({ invoice: saved, preview: shownPreview, next: nextNumber }); })} disabled={busy !== undefined || !profileReady || !registerReady || customerDirty || staleBuyer || blocked || (ready && !shownPreview)}>{busy === 'finalize' ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Stamp data-icon="inline-start" aria-hidden="true" />}{t('invoices.editor.finalize')}</Button>}
        </div>
      </section>
    </div>
    {finalizing && (live
      ? <DirectConfirm company={company} invoice={finalizing.invoice} action="number" expected={finalizing.preview} next={finalizing.next} onClose={() => setFinalizing(undefined)} />
      : <FinalizeDialog company={company} invoice={finalizing.invoice} expected={finalizing.preview?.totals.document_total} expectedDate={finalizing.preview?.date} expectedHash={finalizing.preview?.review_hash} expectedNumber={finalizing.next} onClose={() => setFinalizing(undefined)} />)}
  </div>;
}
