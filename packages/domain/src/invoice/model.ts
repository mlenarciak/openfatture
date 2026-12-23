/**
 * The invoice model (plan §3.3 `InvoiceInput`, `Invoice`; API-02, API-03, API-05, ARCH-05).
 *
 * The **input** schemas are what clients send: decimal strings only, strict objects, at most 500
 * lines and 256 KB of JSON. The **derived** types are what `derive()` returns: every line with its
 * `PrezzoTotale`, the derived lines (`derived: true`), the social-security and stamp-duty blocks,
 * the riepilogo and the totals with a signed `revenue_effect`.
 *
 * A derived invoice round-trips two ways (API-02):
 * - `invoiceToInput(invoice)` gives the canonical input: only what a client writes, with a defaulted
 *   `vat` or date left out so it is defaulted again;
 * - the `Invoice` itself (a GET representation, or a JSON Merge Patch applied to it) is accepted too:
 *   `derive()` strips derived lines and notes (with a warning) and the output-only fields
 *   (`INVOICE_OUTPUT_FIELDS`, `LINE_OUTPUT_FIELDS`), so `derive(derive(x)) = derive(x)`.
 *
 * `invoiceInputSchema` (and its JSON Schema, from which the SDK types are generated) is the canonical
 * input only, and it stays strict. The request body is the canonical input **or** an `Invoice`: an API
 * handler passes the raw body to `derive()`, which strips the output-only fields before it applies the
 * schema. A route must not validate the body with `invoiceInputSchema` itself, or a representation sent
 * back is refused.
 *
 * A draft whose date follows today (`date_source: 'today'`) stays floating only while that date is
 * today: sent back on a later day, its date is kept and fixed, with the `date.pinned` warning, while
 * `invoiceToInput()` leaves the date out, so the canonical input is dated the new today.
 *
 * A value the client sends always wins: the markers `vat_source` and `date_source` only keep a
 * `vat` or date that still equals the engine's default floating, never override a different value.
 */
import { z } from 'zod';
import { causalePagamentoSchema, condizioniPagamentoSchema, modalitaPagamentoSchema, naturaSchema, tipoRitenutaSchema, type Natura, type TipoCassa, type TipoRitenuta, type CausalePagamento, type CondizioniPagamento, type ModalitaPagamento } from '../codes/index.js';
import { civilDateSchema, type CivilDate } from '../civil-date.js';
import { validateIban } from '../identifiers.js';
import { amountSchema, percentageSchema, quantitySchema, unitPriceSchema, type Decimal } from '../money.js';
import { dropUndefinedKeys, fatturapaTextSchema, normalizedIdentifierSchema, partySchema, type Party } from '../parties.js';
import { operationRegimes, type InvoiceCriticalProfile, type OperationRegime } from '../profile.js';
import { FATTURAPA_TEXT_FIELDS } from '../sanitize.js';

/** Limits of one document (ARCH-05). Above them: `422 invoice_too_large`. */
export const INVOICE_LIMITS = Object.freeze({
  max_lines: 500,
  /** The document: its canonical input (`invoiceToInput`) as JSON. */
  max_json_bytes: 256 * 1024,
  /** A request before parsing: a derived invoice sent back carries round-trip markers and output fields, so it may be larger than its document. */
  max_request_bytes: 512 * 1024,
  max_discounts_per_line: 10,
  max_notes: 20,
  /** A note longer than one Causale (200 characters) is split over several. */
  max_note_length: 2000,
  causale_length: 200,
  max_withholding: 4,
  max_altri_dati_gestionali: 50,
});

export const invoiceTypes = ['invoice', 'credit_note', 'debit_note'] as const;
/** `self_invoice` (TD17/18/19) has its own collection and arrives with PR-49. */
export type InvoiceType = (typeof invoiceTypes)[number] | 'self_invoice';
export const invoiceDocumentTypes = ['TD01', 'TD02', 'TD24', 'TD04', 'TD05'] as const;
export type InvoiceDocumentType = (typeof invoiceDocumentTypes)[number];
/** The document types of each `type`; the first is the default. */
export const DOCUMENT_TYPES_BY_TYPE: Readonly<Record<(typeof invoiceTypes)[number], readonly InvoiceDocumentType[]>> = Object.freeze({ invoice: ['TD01', 'TD02', 'TD24'], credit_note: ['TD04'], debit_note: ['TD05'] });

export const lineKinds = ['standard', 'expense_reimbursement_analytic', 'expense_reimbursement_flat'] as const;
/** Kinds only `derive()` creates: they are not in the input schema, and a client sending one on a non-derived line gets `line.kind_derived_only`. */
export const derivedLineKinds = ['stamp_duty_recharge', 'social_security_recharge'] as const;
export type LineKind = (typeof lineKinds)[number] | (typeof derivedLineKinds)[number];

/** Where a line's `vat` came from: the client, the profile's default rate (RF01), or the regime (RF19). */
export type VatSource = 'input' | 'default' | 'regime';

const TEXT = (field: keyof typeof FATTURAPA_TEXT_FIELDS) => fatturapaTextSchema(FATTURAPA_TEXT_FIELDS[field]);
const UNITA_MISURA = { element: 'UnitaMisura', charset: 'basic_latin', max_length: 10 } as const;
const nonNegativeUnitPrice = unitPriceSchema.check(ctx => {
  if (ctx.value.startsWith('-')) ctx.issues.push({ code: 'custom', message: 'invalid_amount_negative', input: ctx.value });
});
const nonNegativeAmount = amountSchema.check(ctx => {
  if (ctx.value.startsWith('-')) ctx.issues.push({ code: 'custom', message: 'invalid_amount_negative', input: ctx.value });
});
const isZeroRate = (rate: string) => /^0+\.00$/.test(rate);

/** One ScontoMaggiorazione block of type SC: a percentage, or an amount per unit (the amount wins when both are given, as SdI computes). */
export const discountSchema = z.strictObject({
  percent: percentageSchema.optional(),
  amount: nonNegativeUnitPrice.optional(),
}).superRefine((discount, ctx) => {
  if (discount.percent === undefined && discount.amount === undefined) ctx.addIssue({ code: 'custom', message: 'line.discount_empty', input: discount });
}).meta({ description: 'A discount: `percent` (cascading on the running price) or `amount` per unit. With both, only `amount` counts (Elenco controlli 2.1, 00423).' });

/**
 * The VAT of a line: a rate, plus a Natura when the rate is 0 (00400) and never otherwise (00401).
 * `legal_reference` fills the riepilogo RiferimentoNormativo: one summary per norm of a Natura, and the
 * first norm of a taxable rate.
 */
export const lineVatSchema = z.strictObject({
  rate: percentageSchema,
  nature: naturaSchema.optional(),
  legal_reference: TEXT('riferimento_normativo').meta({ description: 'FatturaPA RiferimentoNormativo of the VAT summary: at most 100 Latin-1 characters after sanitising. Each distinct norm of a Natura gets its own DatiRiepilogo; a taxable rate has one, with the first norm given (`vat.legal_reference_not_in_summary` names another). A forfettario\'s N2.1 and N2.2 lines cite the regime, or art. 7-ter for services to a business abroad, instead.' }).optional(),
}).superRefine((vat, ctx) => {
  if (typeof vat.rate !== 'string') return;
  if (isZeroRate(vat.rate) && vat.nature === undefined) ctx.addIssue({ code: 'custom', message: 'vat.nature_required', path: ['nature'], input: undefined, params: { sdi_code: '00400' } });
  if (!isZeroRate(vat.rate) && vat.nature !== undefined) ctx.addIssue({ code: 'custom', message: 'vat.nature_forbidden', path: ['nature'], input: vat.nature, params: { sdi_code: '00401' } });
});
export type LineVat = { rate: Decimal; nature?: Natura; legal_reference?: string };

const atecoCode = z.string({ error: 'invalid_ateco_code' }).regex(/^\d{2}\.\d{2}\.\d{2}$/, { error: 'invalid_ateco_code' });

export const invoiceLineInputSchema = z.strictObject({
  description: TEXT('descrizione'),
  /** Quantita; when absent SdI and the totals use 1. */
  quantity: quantitySchema.optional(),
  unit: fatturapaTextSchema(UNITA_MISURA).optional(),
  /** May be negative: an advance deduction or a discount line (API-05). */
  unit_price: unitPriceSchema,
  discounts: z.array(discountSchema).max(INVOICE_LIMITS.max_discounts_per_line).optional(),
  /** Omit it to take the regime's or the profile's default. A forfettario line is always 0% (N2.2). A `vat` given here is explicit. */
  vat: lineVatSchema.optional(),
  /**
   * Round-trip marker from a derived invoice. With `default` or `regime`, a `vat` the engine could
   * have defaulted is defaulted again (it follows a profile or customer change): for RF19 a regime VAT
   * (0% with N2.2, or N2.1 from U-05 for an EU business) of the customer the representation was derived
   * for (`customer_details`) or of the current one; for RF01 the profile's current default. Any other
   * `vat` is explicit, as if the marker were absent. To pin a regime VAT, send `vat_source: 'input'`.
   */
  vat_source: z.enum(['input', 'default', 'regime']).optional().meta({ description: 'Round-trip marker: a `vat` the engine could have defaulted (RF19: 0% with N2.2, or N2.1 for an EU business; RF01: the profile default) stays defaulted; any other `vat` is explicit. Send `input` to pin a regime VAT.' }),
  kind: z.enum(lineKinds).optional(),
  /** For `expense_reimbursement_analytic`: the expense was paid by traceable means (Risposta 213/2026). */
  traceable_payment: z.boolean().optional(),
  period: z.strictObject({ from: civilDateSchema, to: civilDateSchema }).optional(),
  /** The ATECO code of the activity, for a forfettario with activities in several coefficient groups. */
  activity_ateco: atecoCode.optional(),
  item_code: normalizedIdentifierSchema('invalid_item_code', value => (/^[\x21-\x7E]{1,35}$/.test(value) ? undefined : 'format'), 'Article code (CodiceValore), at most 35 characters.', 'SKU-1042').optional(),
}).superRefine((line, ctx) => {
  if (line.traceable_payment !== undefined && line.kind !== 'expense_reimbursement_analytic') ctx.addIssue({ code: 'custom', message: 'line.traceable_payment_kind', path: ['traceable_payment'], input: line.traceable_payment });
  if (line.period && line.period.from > line.period.to) ctx.addIssue({ code: 'custom', message: 'line.period_order', path: ['period'], input: line.period });
}).meta({ description: 'An invoice line as a client writes it (canonical input). Amounts are decimal strings; `unit_price` may be negative. The output-only fields (`number`, `amount`, `counts_as_revenue`, `withholding`, `derived`, `derived_by`) and the derived-only kinds are not part of this schema: when a line of an `Invoice` is sent back, `derive()` removes them before validating it. The withholding base is not editable per line: use `overrides.withholding`.' });
export type InvoiceLineInput = z.output<typeof invoiceLineInputSchema>;

/** The customer: a saved customer (`cus_…`) resolved by the caller, or an inline party. */
export const customerReferenceSchema = z.string({ error: 'invalid_customer_reference' }).regex(/^cus_[0-9A-Za-z]{1,64}$/, { error: 'invalid_customer_reference' });

export const ibanSchema = normalizedIdentifierSchema('invalid_iban', value => { const check = validateIban(value); return check.valid ? undefined : check.reason; }, 'IBAN in electronic format (spaces are removed).', 'IT60X0542811101000000123456');
export const paymentTermsSchema = z.strictObject({
  terms: condizioniPagamentoSchema.optional(),
  method: modalitaPagamentoSchema.optional(),
  due_date: civilDateSchema.optional(),
  iban: ibanSchema.optional(),
});
export type PaymentTerms = { terms?: CondizioniPagamento; method?: ModalitaPagamento; due_date?: CivilDate; iban?: string };

const documentReference = z.strictObject({
  id: z.string().trim().regex(/^[\x20-\x7E]{1,20}$/, { error: 'invalid_document_reference' }),
  date: civilDateSchema.optional(),
  cig: normalizedIdentifierSchema('invalid_cig', value => (/^[A-Z0-9]{1,15}$/.test(value) ? undefined : 'format'), 'CIG.', 'ABC1234567').optional(),
  cup: normalizedIdentifierSchema('invalid_cup', value => (/^[A-Z0-9]{1,15}$/.test(value) ? undefined : 'format'), 'CUP.', 'A12B34567890123').optional(),
});
/** The commercial workflow supplies one explicit partition of the printed TD24 lines. */
export const deliveryReferenceSchema = z.strictObject({
  number: z.string().regex(/^[\x20-\x7e]{1,20}$/).refine(value => value.trim() === value),
  date: civilDateSchema,
  lines: z.array(z.number().int().min(1).max(INVOICE_LIMITS.max_lines)).min(1).max(INVOICE_LIMITS.max_lines)
    .describe('One-based invoice line numbers in ascending order. Include all lines even for a single DDT.'),
});
export const deliveryReferencesSchema = z.array(deliveryReferenceSchema).min(1).max(20);
export const referencesSchema = z.strictObject({
  purchase_order: documentReference.optional(), contract: documentReference.optional(), agreement: documentReference.optional(),
  delivery_notes: deliveryReferencesSchema.optional().describe('DDT for a deferred goods sale. Preview and XML checks also accept these references without consuming quantities.'),
});

/** The document a credit or debit note corrects (DatiFattureCollegate). */
export const relatedDocumentSchema = z.strictObject({
  number: z.string().trim().regex(/^[\x20-\x7E]{1,20}$/, { error: 'invalid_document_reference' }),
  date: civilDateSchema,
  sdi_id: z.string().regex(/^\d{1,18}$/, { error: 'invalid_document_reference' }).optional(),
});

export const altriDatiGestionaliSchema = z.strictObject({
  type: z.string().trim().regex(/^[\x20-\x7E]{1,10}$/, { error: 'invalid_altri_dati_gestionali' }),
  text: TEXT('causale').optional(),
  number: unitPriceSchema.optional(),
  date: civilDateSchema.optional(),
});

/**
 * The FatturaPA blocks an expert may set verbatim (SEC-03). Any other key is `override_path_not_allowed`.
 * Each block is typed by its XSD fragment with the renderer (PR-13); until then `derive()` refuses a
 * block with `derivation.feature_pending`, so no untyped content reaches an invoice.
 */
export const FATTURAPA_OVERRIDE_PATHS = Object.freeze(['DatiOrdineAcquisto', 'DatiContratto', 'DatiConvenzione', 'DatiRicezione', 'DatiDDT', 'DatiTrasporto', 'AltriDatiGestionali', 'Allegati', 'DatiVeicoli'] as const);
export const fatturapaOverridesSchema = z.strictObject(Object.fromEntries(FATTURAPA_OVERRIDE_PATHS.map(path => [path, z.unknown().optional()])) as Record<(typeof FATTURAPA_OVERRIDE_PATHS)[number], z.ZodOptional<z.ZodUnknown>>)
  .meta({ description: `Allowlisted FatturaPA blocks: ${FATTURAPA_OVERRIDE_PATHS.join(', ')}. Identity, regime, transmission data, number, date, totals and riepilogo can never be overridden. The blocks are typed with the XML renderer (PR-13); until then a block is refused with \`derivation.feature_pending\`.` });

/** A note: plain text, or a client note object of a derived invoice (its output-only `causale` is ignored; `derived: true` notes are stripped). */
const noteInput = z.union([z.string(), z.strictObject({ text: z.string() })]);
export const noteText = (note: z.output<typeof noteInput>) => (typeof note === 'string' ? note : note.text);

/** A rate above 0: a 0.00 AliquotaRitenuta would carry a DatiRitenuta with nothing withheld (the profile refuses it too). */
const positiveRate = percentageSchema.check(ctx => {
  if (/^0+\.00$/.test(ctx.value)) ctx.issues.push({ code: 'custom', message: 'invalid_rate_zero', input: ctx.value });
});
export const withholdingInputSchema = z.strictObject({ type: tipoRitenutaSchema, rate: positiveRate, causale: causalePagamentoSchema });

/** The per-invoice overrides (API-02), with the same shape as `Invoice.overrides`. */
export const invoiceOverridesSchema = z.strictObject({
  /** Override of the profile's stamp-duty policy. On a credit note, `true` credits the 2 euro back to the customer (U-14). */
  stamp_duty: z.strictObject({
    charge_customer: z.boolean().optional(),
    applies: z.boolean().meta({ description: 'Explicit stamp-duty decision for RF11 containing N3.6 or N2.2. Confirm the treatment with your accountant. A charge to the customer is a separate choice.' }).optional(),
  }).optional(),
  /** Override of the INPS recharge or the cassa. */
  social_security: z.strictObject({ recharge: z.boolean().optional() }).optional(),
  /**
   * Explicit withholding for this invoice (RF01), replacing the professional's default: for example on
   * agents' commissions, or `[]` for none. Each entry applies its rate to the withholding base (the fees,
   * plus a cassa block with Ritenuta=SI), one entry per type. Forbidden for RF19.
   */
  withholding: z.array(withholdingInputSchema).max(INVOICE_LIMITS.max_withholding).optional(),
});

/** Numbering series: a short identifier (it becomes part of Numero, at most 20 BasicLatin characters, and of a storage key). */
export const seriesSchema = z.string({ error: 'invalid_series' }).trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,9}$/, { error: 'invalid_series' })
  .meta({ description: 'Numbering series: 1 to 10 letters, digits, `_` or `-`, starting with a letter or digit.', examples: ['FV'] });

export const invoiceInputSchema = z.strictObject({
  type: z.enum(invoiceTypes).optional(),
  document_type: z.enum(invoiceDocumentTypes).optional(),
  operation_regime: z.enum(operationRegimes).meta({ description: 'Select an additional tax regime enabled on this company. Omit to use the main regime. RF11 and RF18 support TD01, TD04 and TD05 with explicit 0% VAT, Natura and a legal reference on every line.' }).optional(),
  customer: z.union([customerReferenceSchema, partySchema]),
  /** The invoice `Data` (Europe/Rome). Absent: today, on every derivation (a draft without a fixed date). A date given here is explicit. */
  date: civilDateSchema.optional(),
  /** Round-trip marker from a derived invoice: with `today`, a `date` equal to today stays floating; any other date is explicit. */
  date_source: z.enum(['input', 'today']).optional().meta({ description: 'Round-trip marker: a `date` equal to today stays floating; any other date is explicit.' }),
  series: seriesSchema.optional(),
  lines: z.array(invoiceLineInputSchema).min(1).max(INVOICE_LIMITS.max_lines, { error: 'invoice_too_large' }),
  /** Per-invoice overrides of the profile (API-02). */
  overrides: invoiceOverridesSchema.optional(),
  /** A request-only check: a different computed total is `total_mismatch`, with the breakdown. It is not stored on the invoice. */
  expected_total: amountSchema.optional(),
  payment: paymentTermsSchema.optional(),
  notes: z.array(noteInput).max(INVOICE_LIMITS.max_notes).optional(),
  related_document: relatedDocumentSchema.optional(),
  references: referencesSchema.optional(),
  altri_dati_gestionali: z.array(altriDatiGestionaliSchema).max(INVOICE_LIMITS.max_altri_dati_gestionali).optional(),
  fatturapa_overrides: fatturapaOverridesSchema.optional(),
  client_reference_id: z.string().trim().min(1).max(128).optional(),
  metadata: z.record(z.string().min(1).max(40), z.string().max(500)).check(ctx => {
    if (Object.keys(ctx.value).length > 20) ctx.issues.push({ code: 'custom', message: 'too_big', input: ctx.value, params: { maximum: 20 } });
  }).optional(),
}).superRefine((input, ctx) => {
  if (input.type && input.document_type && !DOCUMENT_TYPES_BY_TYPE[input.type].includes(input.document_type)) {
    ctx.addIssue({ code: 'custom', message: 'document_type.type_mismatch', path: ['document_type'], input: input.document_type, params: { type: input.type, allowed: [...DOCUMENT_TYPES_BY_TYPE[input.type]] } });
  }
  for (const [index, note] of (input.notes ?? []).entries()) {
    const text = noteText(note);
    if (text.length > INVOICE_LIMITS.max_note_length) ctx.addIssue({ code: 'custom', message: 'text_too_long', path: ['notes', index], input: text, params: { element: 'Causale', max_length: INVOICE_LIMITS.max_note_length, length: text.length } });
  }
}).overwrite(dropUndefinedKeys).meta({ description: 'An invoice, credit note or debit note as a client writes it: the canonical input, as `invoiceToInput()` returns it. This schema is strict. The API also accepts an `Invoice` representation sent back: `derive()` first strips its derived lines and notes (with a warning) and its output-only fields, then validates the rest with this schema. So the request body is this schema or an `Invoice`.' });

/** Top-level fields of `Invoice` that only `derive()` writes: `derive()` ignores them on input, so a representation can be sent back. */
export const INVOICE_OUTPUT_FIELDS = Object.freeze([
  'customer_details', 'customer_tax_ids', 'tax_regime', 'social_security', 'withholding_taxes', 'stamp_duty', 'vat_summary', 'totals',
  'delivery', 'sdi_blocked', 'document_channel', 'issuer_rea', 'rules_version', 'derivation_fingerprint',
] as const);
/** Line fields that only `derive()` writes. A provided `amount`, `counts_as_revenue` or `withholding` that differs from the computed one gets `line.output_field_ignored`. */
export const LINE_OUTPUT_FIELDS = Object.freeze(['number', 'amount', 'counts_as_revenue', 'withholding', 'derived', 'derived_by'] as const);
export type InvoiceInput = z.output<typeof invoiceInputSchema>;
export type InvoiceInputPayload = z.input<typeof invoiceInputSchema>;

// ---------------------------------------------------------------------------------------------
// Derived types
// ---------------------------------------------------------------------------------------------

export interface InvoiceDocumentLine {
  /** NumeroLinea, from 1. */
  readonly number: number;
  readonly description: string;
  readonly quantity?: Decimal;
  readonly unit?: string;
  readonly unit_price: Decimal;
  readonly discounts?: readonly { readonly percent?: Decimal; readonly amount?: Decimal }[];
  readonly vat: LineVat;
  readonly vat_source: VatSource;
  readonly kind: LineKind;
  readonly traceable_payment?: boolean;
  readonly period?: { readonly from: CivilDate; readonly to: CivilDate };
  readonly activity_ateco?: string;
  readonly item_code?: string;
  /** PrezzoTotale. */
  readonly amount: Decimal;
  readonly derived: boolean;
  readonly derived_by?: 'stamp_duty' | 'social_security';
  /** False only for an analytic reimbursement paid by traceable means: it is neither revenue nor counted toward the thresholds. */
  readonly counts_as_revenue: boolean;
  /** DettaglioLinee/Ritenuta = SI: true on a line in the withholding base of an invoice with `withholding_taxes`, false otherwise. Output only. */
  readonly withholding: boolean;
}

/**
 * DatiCassaPrevidenziale, or the recharge as a line when U-06 is `line`. An RF01 professional's cassa
 * has one entry per VAT rate and Natura of the fees it is charged on.
 */
export interface SocialSecurityEntry {
  readonly type: TipoCassa;
  readonly rate: Decimal;
  readonly base: Decimal;
  readonly amount: Decimal;
  readonly vat: LineVat;
  /** Ritenuta = SI: the contribution is in the withholding base (RF01, when the profile says so and the invoice has withholding). */
  readonly withholding: boolean;
  readonly encoding: 'cassa_block' | 'line';
}

/** DatiRitenuta: one per type. `amount` = rate × `base` (the base is not a FatturaPA field). */
export interface WithholdingEntry {
  readonly type: TipoRitenuta;
  readonly rate: Decimal;
  readonly base: Decimal;
  readonly amount: Decimal;
  readonly causale: CausalePagamento;
}

export interface StampDutyOutcome {
  /** True when the non-VAT amounts exceed the threshold: DatiBollo is required. */
  readonly applies: boolean;
  /** BolloVirtuale = SI (false for a paper document, which needs a physical stamp). */
  readonly virtual: boolean;
  readonly amount: Decimal;
  readonly threshold: Decimal;
  /** The non-VAT amounts compared with the threshold (derived lines excluded). */
  readonly trigger_base: Decimal;
  readonly charged_to_customer: boolean;
  /** True when the 2 euro are in ImportoTotaleDocumento, through the recharge line. */
  readonly included_in_total: boolean;
}

export interface VatSummaryEntry {
  readonly rate: Decimal;
  readonly nature?: Natura;
  readonly esigibilita?: 'I' | 'D' | 'S';
  readonly taxable_amount: Decimal;
  readonly vat_amount: Decimal;
  readonly legal_reference?: string;
}

export interface InvoiceTotals {
  /** Σ PrezzoTotale of the client's lines (derived lines excluded). */
  readonly lines: Decimal;
  /** Σ social security (cassa blocks and recharge lines). */
  readonly social_security: Decimal;
  /** The derived stamp-duty recharge line (0.00 without one). */
  readonly stamp_duty_recharge: Decimal;
  /** Σ ImponibileImporto = lines + social_security + stamp_duty_recharge. */
  readonly taxable: Decimal;
  readonly vat: Decimal;
  /** ImportoTotaleDocumento = taxable + vat. Withholding is not subtracted. */
  readonly document_total: Decimal;
  readonly withholding: Decimal;
  /** ImportoPagamento = document_total − withholding. */
  readonly amount_payable: Decimal;
  /** +document_total for invoices and debit notes, −document_total for credit notes, 0 for self-invoices (API-03). */
  readonly revenue_effect: Decimal;
}

export interface InvoiceNote {
  /** The note as written (a derived wording, or the client's note as typed). */
  readonly text: string;
  readonly derived: boolean;
  readonly derived_by?: 'regime_wording' | 'no_withholding_wording' | 'reverse_charge_wording';
  /** The Causale elements of the note: sanitised to Latin-1 and split at 200 characters. Output only. */
  readonly causale: readonly string[];
}

export interface DeliveryOutcome {
  /** CodiceDestinatario: a channel code, `0000000`, `XXXXXXX` or the PA office code. */
  readonly recipient_code: string;
  readonly pec?: string;
  readonly channel: 'recipient_code' | 'pec' | 'none' | 'foreign' | 'pa_office';
  readonly courtesy_copy: boolean;
}

/** The customer's IdFiscaleIVA and CodiceFiscale as they go into CessionarioCommittente. */
export interface CustomerTaxIds {
  readonly vat?: { readonly country: string; readonly id: string };
  readonly tax_code?: string;
}

export interface InvoiceOverrides {
  readonly stamp_duty?: { readonly charge_customer?: boolean; readonly applies?: boolean };
  readonly social_security?: { readonly recharge?: boolean };
  readonly withholding?: readonly { readonly type: TipoRitenuta; readonly rate: Decimal; readonly causale: CausalePagamento }[];
}

/** The derived document: what `derive()` returns and PR-31 persists, with `defaults_applied` and `warnings` beside it. */
export interface Invoice {
  readonly type: (typeof invoiceTypes)[number];
  readonly document_type: InvoiceDocumentType;
  readonly date: CivilDate;
  readonly date_source: 'input' | 'today';
  readonly series?: string;
  /** The customer as the input gave it: a saved customer's ID, or the inline party. */
  readonly customer: string | Party;
  /** Frozen snapshot of the customer. */
  readonly customer_details: Party;
  readonly customer_tax_ids: CustomerTaxIds;
  readonly operation_regime?: OperationRegime;
  /** Effective RegimeFiscale of this document. The issuer profile retains its main regime. */
  readonly tax_regime: 'RF19' | 'RF01' | OperationRegime;
  readonly lines: readonly InvoiceDocumentLine[];
  readonly social_security: readonly SocialSecurityEntry[];
  readonly withholding_taxes: readonly WithholdingEntry[];
  readonly stamp_duty: StampDutyOutcome;
  /** The derived diciture first, then the client's notes, each with its Causale elements (at most 200 characters each). */
  readonly notes: readonly InvoiceNote[];
  readonly vat_summary: readonly VatSummaryEntry[];
  readonly totals: InvoiceTotals;
  readonly payment?: PaymentTerms & { readonly amount: Decimal };
  readonly delivery: DeliveryOutcome;
  /** True when the document must not go through SdI (health services to a private patient): a PDF-only `paper_health` document. */
  readonly sdi_blocked: boolean;
  readonly document_channel: 'sdi' | 'paper_health';
  /** IscrizioneREA of the issuer, from the profile: required for the legal forms in the Registro delle Imprese (art. 2250 c.c.). */
  readonly issuer_rea?: NonNullable<InvoiceCriticalProfile['rea']>;
  readonly overrides: InvoiceOverrides;
  readonly related_document?: z.output<typeof relatedDocumentSchema>;
  readonly references?: z.output<typeof referencesSchema>;
  readonly altri_dati_gestionali?: readonly z.output<typeof altriDatiGestionaliSchema>[];
  readonly fatturapa_overrides?: Readonly<Record<string, unknown>>;
  readonly client_reference_id?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** For example `it-2026.1+sdi-1.8.4`. */
  readonly rules_version: string;
  /** Fingerprint of the profile, customer, rule pack and register choices the derivation used (`isDerivationStale`). */
  readonly derivation_fingerprint: string;
}

/**
 * The canonical input that derives `invoice` again (API-02): the fields a client writes, with the
 * derived lines and notes left out, a defaulted `vat` left out (so it follows the profile), and the
 * date left out when it was today's. `expected_total` is a request-only check and is not part of it.
 * Apply a JSON Merge Patch to this, or send the `Invoice` itself back: both derive to the same invoice,
 * except for a floating date on a later day (the representation keeps its date, with `date.pinned`;
 * this input takes the new today).
 */
export function invoiceToInput(invoice: Invoice): Record<string, unknown> {
  const lines = invoice.lines.filter(line => !line.derived).map(line => dropUndefinedKeys({
    description: line.description, quantity: line.quantity, unit: line.unit, unit_price: line.unit_price, discounts: line.discounts,
    vat: line.vat_source === 'input' ? line.vat : undefined, kind: line.kind === 'standard' ? undefined : line.kind, traceable_payment: line.traceable_payment, period: line.period,
    activity_ateco: line.activity_ateco, item_code: line.item_code,
  }));
  const payment = invoice.payment ? (({ amount: _amount, ...terms }) => terms)(invoice.payment) : undefined;
  const notes = invoice.notes.filter(note => !note.derived).map(note => note.text);
  return dropUndefinedKeys({
    type: invoice.type, document_type: invoice.document_type, date: invoice.date_source === 'today' ? undefined : invoice.date, series: invoice.series,
    operation_regime: invoice.operation_regime,
    customer: invoice.customer,
    lines,
    overrides: Object.keys(invoice.overrides).length > 0 ? invoice.overrides : undefined,
    payment: payment && Object.keys(payment).length > 0 ? payment : undefined,
    notes: notes.length > 0 ? notes : undefined,
    related_document: invoice.related_document, references: invoice.references, altri_dati_gestionali: invoice.altri_dati_gestionali,
    fatturapa_overrides: invoice.fatturapa_overrides, client_reference_id: invoice.client_reference_id, metadata: invoice.metadata,
  });
}
