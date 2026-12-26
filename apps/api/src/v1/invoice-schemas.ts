/**
 * The `/v1` invoice contract (plan §2.2, §3.3 `Invoice`; API-02, API-03, API-10a): the request (the canonical input,
 * or an `Invoice` sent back), the representation, the list rows, the preview and the validation. The examples are
 * derived at load from a synthetic draft with the domain engine, so they are always what the API answers.
 */
import { z } from 'zod';
import { reviewHash } from './invoice-review.js';
import {
  civilDateSchema, createPresetProfile, createSyntheticIdentifiers, derive, invoiceDocumentTypes, invoiceInputSchema, invoiceTypes, IT_RULE_PACKS, partySchema,
  type Invoice,
} from '@openfatture/domain';
import { INVOICE_ID, INVOICE_STATUSES } from '../repo/index.js';

const timestamp = z.iso.datetime();
const decimal = (what: string) => z.string().describe(`${what}: a decimal string.`);
const civilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** An advisory, shaped like the warnings of `/v1/fatturapa/render`: `code`, `pointer`, localised `message`, the FatturaPA path. */
export const invoiceWarningSchema = z.object({
  code: z.string().describe('The rule (`numbering.date_order`, `fiscal.uncertain_default`, `line.derived_stripped`, …).'),
  pointer: z.string().describe('JSON Pointer of the request member the warning is about; empty when no member gives the element.'),
  invoice_pointer: z.string().optional().describe('For an element of the derived invoice that no request member gives (a summary, a derived line), its JSON Pointer in the invoice.'),
  uncertainty: z.string().regex(/^U-\d{2}$/).optional().describe('The item of the uncertainty register (plan §3.9) to confirm with the commercialista.'),
  message: z.string().describe('The advisory, in the language of `Accept-Language`.'),
  sdi_code: z.string().optional(), fatturapa_path: z.string().optional(), source_url: z.url().optional(),
}).meta({ id: 'InvoiceWarning', description: 'An advisory of the derivation, the renderer or the numbering: never blocking.' });
type Warning = z.output<typeof invoiceWarningSchema>;

export const defaultAppliedSchema = z.object({
  pointer: z.string().describe('JSON Pointer into the invoice of the value the rule set.'),
  rule: z.string().describe('The rule (`regime.rf19.vat_not_applicable`, `stamp_duty.recharge_line`, …).'),
  explanation: z.string().describe('Why, in the language of `Accept-Language`.'),
  source_url: z.url(), confidence: z.enum(['V', 'S', 'U', 'P']).describe('Verified, secondary source, uncertain or proposed (plan §3.10).'),
  value: z.unknown().optional(), uncertainty: z.string().regex(/^U-\d{2}$/).optional(),
  setting: z.object({ value: z.unknown(), is_default: z.boolean(), verified_by_accountant: z.boolean() }).optional().describe('For a [U] choice: the value in effect, whether it is OpenFatture\'s default, and whether the commercialista verified it.'),
}).meta({ id: 'InvoiceDefaultApplied', description: 'A value the derivation set from the regime, the profile or the rule pack (plan §3.4 \"Explainability\").' });

const lineVat = z.object({ rate: decimal('AliquotaIVA'), nature: z.string().optional(), legal_reference: z.string().optional() });
const lineSchema = z.object({
  number: z.int().positive().describe('NumeroLinea.'), description: z.string(), quantity: decimal('Quantita').optional(), unit: z.string().optional(),
  unit_price: decimal('PrezzoUnitario'), discounts: z.array(z.object({ percent: z.string().optional(), amount: z.string().optional() })).optional(),
  vat: lineVat, vat_source: z.enum(['input', 'default', 'regime']).describe('Where `vat` came from; send it back so a defaulted VAT stays defaulted.'),
  kind: z.string().describe('`standard`, an expense reimbursement, or a derived kind (`stamp_duty_recharge`, `social_security_recharge`).'),
  traceable_payment: z.boolean().optional(), period: z.object({ from: civilDate, to: civilDate }).optional(), activity_ateco: z.string().optional(), item_code: z.string().optional(),
  amount: decimal('PrezzoTotale'), derived: z.boolean().describe('Added by the derivation (the stamp-duty recharge): stripped from every write, with a warning (API-02).'),
  derived_by: z.enum(['stamp_duty', 'social_security']).optional(), counts_as_revenue: z.boolean(), withholding: z.boolean().describe('DettaglioLinee/Ritenuta = SI.'),
}).meta({ id: 'InvoiceLine', description: 'A line of the derived invoice (DettaglioLinee).' });
const invoicePartySchema = partySchema.meta({ id: 'InvoiceParty', description: 'The customer as the invoice names it: a business, a public administration, a private person or a foreign party.' });
/** The derived invoice (plan §3.3), as `derive()` returns it. */
const review = z.string().regex(/^[0-9a-f]{64}$/).describe('Opaque review hash of this derived document, including the buyer, VAT, stamp, series and resolved date. Use expected_review_hash on finalize and send. Independent of the XML artifact hash and the allocated number.');
export const invoiceDocumentShape = {
  review_hash: review,
  type: z.enum(invoiceTypes), document_type: z.enum(invoiceDocumentTypes),
  date: civilDate.describe('Data, Europe/Rome.'),
  date_source: z.enum(['input', 'today']).describe('`today`: the draft is dated the day it is derived (a draft without a fixed date); finalize fixes it.'),
  series: z.string().optional().describe('The numbering series code; absent: the company\'s default series.'),
  customer: z.union([z.string(), invoicePartySchema]).describe('As sent: a saved customer\'s ID, or the inline party.'),
  customer_details: invoicePartySchema.describe('The frozen snapshot of the customer the invoice was derived for.'),
  customer_tax_ids: z.object({ vat: z.object({ country: z.string(), id: z.string().regex(/^[\x21-\x7E]{1,28}$/).describe('IdCodice: 1 to 28 printable ASCII characters (a foreign tax ID may hold `-`, `/` or `.`).') }).optional(), tax_code: z.string().optional() }),
  tax_regime: z.enum(['RF19', 'RF01', 'RF11', 'RF18']).describe('Effective RegimeFiscale of this document. To select an enabled additional regime use operation_regime.'),
  operation_regime: invoiceInputSchema.shape.operation_regime,
  lines: z.array(lineSchema),
  social_security: z.array(z.object({ type: z.string(), rate: z.string(), base: z.string(), amount: z.string(), vat: lineVat, withholding: z.boolean(), encoding: z.enum(['cassa_block', 'line']) })),
  withholding_taxes: z.array(z.object({ type: z.string(), rate: z.string(), base: z.string(), amount: z.string(), causale: z.string() })),
  stamp_duty: z.object({ applies: z.boolean(), virtual: z.boolean(), amount: z.string(), threshold: z.string(), trigger_base: z.string(), charged_to_customer: z.boolean(), included_in_total: z.boolean() }),
  notes: z.array(z.object({ text: z.string(), derived: z.boolean(), derived_by: z.string().optional(), causale: z.array(z.string()) })).describe('The derived wording first (stripped from every write), then your notes; each with its Causale elements.'),
  vat_summary: z.array(z.object({ rate: z.string(), nature: z.string().optional(), esigibilita: z.enum(['I', 'D', 'S']).optional(), taxable_amount: z.string(), vat_amount: z.string(), legal_reference: z.string().optional() })),
  totals: z.object({
    lines: z.string(), social_security: z.string(), stamp_duty_recharge: z.string(), taxable: z.string(), vat: z.string(), document_total: decimal('ImportoTotaleDocumento'),
    withholding: z.string(), amount_payable: decimal('ImportoPagamento'), revenue_effect: decimal('The signed effect on revenue: + for an invoice or a debit note, − for a credit note (API-03)'),
  }),
  payment: z.object({ terms: z.string().optional(), method: z.string().optional(), due_date: civilDate.optional(), iban: z.string().optional(), amount: z.string() }).optional(),
  delivery: z.object({ recipient_code: z.string(), pec: z.string().optional(), channel: z.enum(['recipient_code', 'pec', 'none', 'foreign', 'pa_office']), courtesy_copy: z.boolean() }),
  sdi_blocked: z.boolean(), document_channel: z.enum(['sdi', 'paper_health']),
  issuer_rea: z.record(z.string(), z.unknown()).optional(),
  overrides: z.object({ stamp_duty: z.object({ charge_customer: z.boolean().optional(), applies: z.boolean().optional() }).optional(), social_security: z.object({ recharge: z.boolean().optional() }).optional(), withholding: z.array(z.object({ type: z.string(), rate: z.string(), causale: z.string() })).optional() }),
  related_document: z.object({ number: z.string(), date: civilDate, sdi_id: z.string().optional() }).optional(),
  references: z.record(z.string(), z.unknown()).optional(), altri_dati_gestionali: z.array(z.record(z.string(), z.unknown())).optional(),
  client_reference_id: z.string().optional(), metadata: z.record(z.string(), z.string()).optional(),
  rules_version: z.string().describe('The rule pack and the SdI rule set the invoice was derived with (`it-2026.1+sdi-1.8.4`).'),
  derivation_fingerprint: z.string().describe('What the derivation depended on: a change of profile, customer or rule pack makes a draft `derivation_stale`.'),
};
const explained = { defaults_applied: z.array(defaultAppliedSchema), warnings: z.array(invoiceWarningSchema) };

/** An SdI error of a rejection (NS), with SdI's own description and what to do (packages/fatturapa `sdi-codes.ts`). */
export const sdiErrorSchema = z.object({
  code: z.string().describe('The SdI error code (`00404`, `00423`, …).'),
  description: z.string().describe('SdI\'s own description, in Italian, as in the rejection receipt.'),
  summary: z.string().describe('What the code means, in the language of `Accept-Language`.'),
  hint: z.string().describe('What to do, in the language of `Accept-Language`.'),
  fatturapa_path: z.string().optional(), source_url: z.url(),
  origin: z.enum(['validator', 'registry', 'test_scenario', 'recipient_code']).describe('`validator` and `registry`: SdI\'s checks; `test_scenario` and `recipient_code`: an outcome the sandbox was asked for, so the file itself may be valid.'),
}).meta({ id: 'SdiError', description: 'One error of an SdI rejection (RicevutaScarto).' });

// Examples: a synthetic forfettario's draft, derived with the engine itself.
const IDS = createSyntheticIdentifiers(3131);
const EXAMPLE_CUSTOMER = { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: IDS.partitaIva(), address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' } } as const;
export const EXAMPLE_INPUT = { customer: EXAMPLE_CUSTOMER, lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00' }], payment: { method: 'MP05', due_date: '2026-12-31' } };
const derived = derive(EXAMPLE_INPUT, { profile: createPresetProfile('forfettario_professional'), rules: IT_RULE_PACKS, today: '2026-12-07' });
export const EXAMPLE_DOCUMENT = derived.invoice as Invoice;
const exampleReview = reviewHash(EXAMPLE_DOCUMENT, false);
const EXAMPLE_WARNINGS: Warning[] = [];
const EXAMPLE_DEFAULTS = derived.defaults_applied.slice(0, 2).map(entry => ({ ...entry, explanation: entry.explanation.en }));
const META = { object: 'invoice', id: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: false } as const;
const STAMPS = { version: 1, revision: 1, created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z' };

/** The transmission as the invoice shows it (§3.8, PR-35). */
export const invoiceSdiSchema = z.object({
  phase: z.enum(['queued', 'in_flight', 'reconciling']).nullable().describe('While `submitting`: `queued` (waiting for the provider), `in_flight` (handed over, no SdI answer yet), `reconciling` (the provider\'s answer was lost: OpenFatture finds out whether the file arrived, and never sends it twice). Null in every other status.'),
  scheduled_for: timestamp.nullable().describe('While queued: when the file is expected to go out.'),
  best_attempt: z.int().min(1).describe('The attempt the status comes from (`GET …/transmissions`): delivered beats not delivered, which beats submitted, in flight, rejected and failed, in that order.'),
  attempts: z.int().min(1), adapter: z.string().describe('`sandbox` in test mode.'),
  file_name: z.string().nullable().describe('The name of the file sent (`IT…_xxxxx.xml`).'),
  sdi_id: z.string().nullable().describe('IdentificativoSdI, once SdI has the file.'),
  delivered_at: z.string().nullable().describe('RC: when SdI delivered it (DataOraConsegna).'),
  available_at: civilDate.nullable().describe('MC: the day SdI put it in the customer\'s reserved area (DataMessaADisposizione).'),
  errors: z.array(sdiErrorSchema).max(20).describe('`rejected`: SdI\'s errors, at most 20 (`errors_truncated`); the attempt has every one.'),
  errors_truncated: z.boolean().optional(),
  issues: z.array(z.object({ code: z.string(), message: z.string() })).max(20).describe('`transmission_failed`: why the file never reached SdI.'),
  operator_alarm: z.boolean().describe('The transmission waits for an OpenFatture operator: a send stopped by the last-line check (the file did not match the invoice, SEC-03), a lost answer that could not be reconciled, or a receipt that does not match the file. No new send or reopen until the operator decides.'),
  sent_at: timestamp.describe('When the invoice was first sent.'),
}).meta({ id: 'InvoiceSdi', description: 'Where the invoice\'s transmission to SdI stands, from its best attempt.' });
const fiscalIssuance = z.enum(['not_issued', 'pending', 'issued', 'contested']).describe('`issued` once SdI delivered it (RC) or made it available in the customer\'s reserved area (MC); `pending` while it is sent and unanswered; `not_issued` before it is sent, after a rejection (NS) or a transmission failure. `contested` is for public bodies (later).');

const lifecycle = {
  object: z.literal('invoice'), id: z.string().regex(INVOICE_ID).describe('The invoice ID (`inv_…`).'), livemode: z.boolean(),
  status: z.enum(INVOICE_STATUSES).describe('`draft` (editable, no number), `finalized` (numbered: send it, or reopen or void it), `voided` (its number released); once sent, the status of its best transmission attempt: `submitting` (see `sdi.phase`), `submitted` (SdI has it), `delivered` (RC), `not_delivered` (MC: SdI could not deliver it and put it in the customer\'s reserved area; it is issued), `rejected` (NS: not issued, send it again once fixed), `transmission_failed` (it never reached SdI: send it again). Clients must tolerate statuses added later.'),
  origin_lines: z.array(z.int().positive()).max(500).optional().describe('Read-only original line numbers for the adjustment, in entered line order. Excludes automatic lines.'),
  origin_recurrence: z.object({
    id: z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}$/), cycle: z.int().positive().max(120),
    occurrence_key: z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}\/\d{3}$/), source: z.string().regex(INVOICE_ID),
    review_sha256: z.string().regex(/^[a-f0-9]{64}$/), draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional().describe('Original schedule, stable cycle key and hashes of the reviewed plan and unmodified draft. Independent of the current status.'),
  origin_deliveries: z.object({
    id: z.string().regex(/^dbi_[0-9A-HJKMNP-TV-Z]{26}$/), review_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional().describe('Read-only consolidation ID and hashes of the DDT selection and the resulting unnumbered TD24.'),
  origin_quote: z.object({
    id: z.string().regex(/^qte_[0-9A-HJKMNP-TV-Z]{26}$/), quote_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    draft_review_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional().describe('Original accepted quote and the review hash at conversion. Compare to the current review_hash to detect subsequent changes. No fiscal status is inferred.'),
  origin_import: z.object({
    id: z.string().regex(/^imp_[0-9A-HJKMNP-TV-Z]{26}$/), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    review_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional().describe('Read-only imported original, its exact file digest and the owner decision used to create the credit draft.'),
  origin_invoice: z.string().regex(INVOICE_ID).optional().describe('Read-only ID of the issued invoice a credit or debit note adjusts.'),
  number: z.string().nullable().describe('Numero: assigned at finalize, kept when the invoice is reopened; null on a draft never finalized.'),
  version: z.int().min(1).describe('Increases with every change: the `ETag`, for `If-Match`.'),
  revision: z.int().min(1).describe('Increases when a finalized invoice is reopened (FISC-09).'),
  created: timestamp, updated: timestamp,
  finalized_at: timestamp.nullable().describe('When it was last finalized; null on a draft never finalized.'),
  exported_at: timestamp.nullable().describe('Live mode: when a file of this invoice was first downloaded. Its number counts as issued from then on: the invoice never voids (`409 invoice_exported`) and keeps its date (`422 numbering.date_held`). Null otherwise, and always in test mode.'),
};
export const invoiceSchema = z.object({
  ...lifecycle, fiscal_issuance: fiscalIssuance, sdi: invoiceSdiSchema.nullable().describe('Null until the invoice is sent.'), ...invoiceDocumentShape, ...explained,
  derivation_stale: z.boolean().describe('A draft that would derive differently now (another profile, customer, rule pack or day): the next write or finalize derives it again (API-10a). Always false once finalized.'),
  artifacts: z.object({
    canonical: z.object({
      sha256: z.string(), bytes: z.int(), created: timestamp,
      downloaded_at: timestamp.nullable().describe('Live mode: when this file was first downloaded. Its holder may have sent it to SdI, so from then on the invoice never voids (`409 invoice_exported`), keeps its date, and reopens only after SdI rejected the file (`reason: sdi_rejected`). A file rendered again after such a reopen starts at null. Always null in test mode.'),
    }).nullable().describe('The canonical render of the finalized invoice (FISC-05): `GET /v1/invoices/{id}/xml`.'),
  }),
}).meta({
  id: 'Invoice', description: 'An invoice of one mode: the derived document with its lifecycle, the defaults the derivation applied and its advisories.',
  examples: [{ ...META, status: 'draft', number: null, ...STAMPS, finalized_at: null, exported_at: null, fiscal_issuance: 'not_issued', sdi: null, ...EXAMPLE_DOCUMENT, review_hash: exampleReview, defaults_applied: EXAMPLE_DEFAULTS, warnings: EXAMPLE_WARNINGS, derivation_stale: false, artifacts: { canonical: null } }],
});

export const invoiceListItemSchema = z.object({
  ...lifecycle, fiscal_issuance: fiscalIssuance,
  sdi: invoiceSdiSchema.pick({ phase: true, best_attempt: true, sdi_id: true, delivered_at: true, available_at: true, operator_alarm: true }).nullable().describe('Null until the invoice is sent; `GET /v1/invoices/{id}` has the rest.'),
  type: z.enum(invoiceTypes), document_type: z.enum(invoiceDocumentTypes), date: civilDate, series: z.string().nullable().describe('The numbering series code; null: the company\'s default series (`FV` unless changed).'),
  customer: z.string().nullable().describe('The saved customer\'s ID; null for an inline party.'), customer_name: z.string().describe('The customer\'s name, or first and last name.'),
  totals: z.object({ document_total: z.string(), amount_payable: z.string(), revenue_effect: z.string() }),
  client_reference_id: z.string().nullable(),
}).meta({ id: 'InvoiceListItem', description: 'An invoice in a list: what a table shows, without lines. `GET /v1/invoices/{id}` has the rest.' });
const LIST_ITEM_EXAMPLE = {
  ...META, status: 'draft', number: null, ...STAMPS, finalized_at: null, exported_at: null, fiscal_issuance: 'not_issued', sdi: null, type: 'invoice', document_type: 'TD01', date: '2026-12-07', series: null, customer: null, customer_name: EXAMPLE_CUSTOMER.name,
  totals: { document_total: EXAMPLE_DOCUMENT.totals.document_total, amount_payable: EXAMPLE_DOCUMENT.totals.amount_payable, revenue_effect: EXAMPLE_DOCUMENT.totals.revenue_effect }, client_reference_id: null,
};
export const invoiceListSchema = z.object({ object: z.literal('list'), data: z.array(invoiceListItemSchema), has_more: z.boolean(), next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.') })
  .meta({ id: 'InvoiceList', description: 'One page of invoices, by date and number, newest first.', examples: [{ object: 'list', data: [LIST_ITEM_EXAMPLE], has_more: false, next_cursor: null }] });

/**
 * The request as documented: the canonical input (`invoiceInputSchema`, without `fatturapa_overrides`, which are
 * refused until they are typed, SEC-03). At run time the handler hands the raw body to `derive()`, which also accepts
 * an `Invoice` sent back (PR-09): its output-only members are dropped, and its derived lines with a warning.
 */
const { fatturapa_overrides: _overrides, ...previewShape } = invoiceInputSchema.shape;
// Only the delivery workflow may reserve DDT quantities for a persisted document.
const requestShape = { ...previewShape, references: previewShape.references.unwrap().omit({ delivery_notes: true }).optional() };
const REQUEST_TEXT = 'An invoice as you write it (the canonical input), or an `Invoice` representation sent back: its output-only members (totals, summaries, `customer_details`, …) are ignored and its derived lines and notes dropped, with a `line.derived_stripped` warning (API-02). An RF01 S.r.l. can enable additional activities on its profile. Set operation_regime on each affected invoice. TD02 is for ordinary advances only. Amounts are decimal strings. At most 500 lines and 256 KB (`invoice_too_large`). `expected_total` is a check: another computed total is `422` with the breakdown.';
export const invoiceRequestSchema = z.strictObject(requestShape).meta({ id: 'InvoiceCreateRequest', description: REQUEST_TEXT, examples: [EXAMPLE_INPUT] });
export const invoicePatchSchema = z.record(z.string(), z.unknown()).meta({
  id: 'InvoicePatchRequest',
  description: 'A JSON Merge Patch (RFC 7396) of the draft\'s canonical input: members replace, `null` removes, arrays (`lines`, `notes`) are replaced whole. The full `Invoice` sent back works too: its read-only and output-only members are ignored and its derived lines dropped, so a round trip never duplicates the stamp-duty line.',
  examples: [{ lines: [{ description: 'Consulenza di dicembre', unit_price: '1200.00' }] }, { date: null }],
});
export const previewRequestSchema = z.strictObject({ ...previewShape, target_total: z.string().optional().describe('Solves the unit price of a single-line invoice so that ImportoTotaleDocumento equals this amount (\"Calcola dal totale\").') })
  .meta({ id: 'InvoicePreviewRequest', description: `${REQUEST_TEXT} Nothing is stored.`, examples: [{ ...EXAMPLE_INPUT, target_total: '1000.00' }] });

export const invoicePreviewSchema = z.object({
  object: z.literal('invoice_preview'), livemode: z.boolean(), ...invoiceDocumentShape, ...explained,
  target_total: z.object({ target: z.string(), unit_price: z.string().describe('The unit price of the line that gives the target total.') }).optional(),
}).meta({ id: 'InvoicePreview', description: 'The invoice derived as it would be stored, with the company\'s profile. Nothing is stored or numbered.', examples: [{ object: 'invoice_preview', livemode: false, ...EXAMPLE_DOCUMENT, review_hash: exampleReview, ...{ defaults_applied: EXAMPLE_DEFAULTS, warnings: EXAMPLE_WARNINGS } }] });

/** A problem item, as `errors[]` of `422 validation_failed`. */
const errorItem = z.object({
  pointer: z.string(), invoice_pointer: z.string().optional(), code: z.string(), detail: z.string(),
  sdi_code: z.string().optional(), fatturapa_path: z.string().optional(), source_url: z.url().optional(),
});
export const invoiceValidationSchema = z.object({
  object: z.literal('invoice_validation'), livemode: z.boolean(),
  valid: z.boolean().describe('True when the invoice derives without errors and its FatturaPA file passes every schema and SdI check that needs no registry.'),
  errors: z.array(errorItem).max(20).describe('What blocks it: the derivation\'s and the renderer\'s errors, then the file\'s failed checks (with `sdi_code`). At most 20, the first in order; `errors_truncated` says when there were more.'),
  warnings: z.array(invoiceWarningSchema),
  xml: z.string().optional().describe('In test mode only: the FatturaPA test file (its first Causale is the test marker, its Numero a placeholder).'),
  errors_truncated: z.boolean().optional().describe('True when there were more errors than the 20 listed: fix those and validate again.'),
  xsd_version: z.string().optional(), rule_set: z.string().optional(),
}).meta({ id: 'InvoiceValidation', description: 'Whether an invoice would finalize: derived, rendered and validated like `finalize`, with a placeholder number. Nothing is stored.', examples: [{ object: 'invoice_validation', livemode: false, valid: true, errors: [], warnings: [], xsd_version: '1.2.3', rule_set: 'sdi-1.8.4' }] });

const statusTotals = z.object({
  status: z.enum(INVOICE_STATUSES), count: z.int().min(0),
  document_total: decimal('Σ ImportoTotaleDocumento'), revenue_effect: decimal('Σ the signed revenue effect'),
});
export const invoiceSummarySchema = z.object({
  object: z.literal('invoice_summary'), livemode: z.boolean(), year: z.int().describe('The calendar year of the document dates.'), currency: z.literal('EUR'),
  count: z.int().min(0).describe('The numbered invoices of the year: `finalized` and every transmission status (`submitting` … `delivered`, a `rejected` or `transmission_failed` one included, as it keeps its number). Drafts, reopened drafts included, and voided invoices are counted only in `by_status`; `by_status` also tells issued invoices (`delivered`, `not_delivered`) from the rest.'),
  document_total: decimal('Σ ImportoTotaleDocumento of the numbered invoices, as printed (a credit note adds its own positive total)'),
  revenue_effect: decimal('Σ the revenue effect of the numbered invoices: + for an invoice or a debit note, − for a credit note (API-03)'),
  by_status: z.array(statusTotals).describe('Every status, with its count and totals (drafts and voided invoices included).'),
  complete: z.boolean().describe('False when the summary stopped before the end of the year (100 pages of the index or 10 seconds): the totals cover the latest invoices by date.'),
}).meta({
  id: 'InvoiceSummary', description: 'Counts by status and totals for numbered documents in one year and mode. Includes rejected and failed transmissions. This is not a payments report.',
  examples: [{
    object: 'invoice_summary', livemode: false, year: 2026, currency: 'EUR', count: 1, document_total: '1042.00', revenue_effect: '1042.00',
    by_status: [{ status: 'draft', count: 2, document_total: '2084.00', revenue_effect: '2084.00' }, { status: 'finalized', count: 1, document_total: '1042.00', revenue_effect: '1042.00' }, { status: 'voided', count: 0, document_total: '0.00', revenue_effect: '0.00' }],
    complete: true,
  }],
});

export const artifactLinkSchema = z.object({
  object: z.literal('artifact_link'), artifact: z.literal('canonical').describe('Which file: `canonical`, the render made at finalize.'),
  url: z.url().describe('The download link: a GET of it (a navigation, no headers) answers the file as an attachment.'),
  file_name: z.string().describe('The file name the download takes.'),
  expires_at: timestamp.describe('When the link stops working (5 minutes).'),
}).meta({
  id: 'ArtifactLink', description: 'A short-lived download link of an invoice file (`GET /v1/invoices/{id}/xml?redirect=false`).',
  examples: [{ object: 'artifact_link', artifact: 'canonical', url: 'https://workspace.s3.eu-south-1.amazonaws.com/renders/cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF/0f3c2a5e.xml?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=5e1d', file_name: 'FV-2026-1.xml', expires_at: '2026-12-07T10:05:00.000Z' }],
});

export const documentChecks = {
  expected_review_hash: review.optional().describe('Require the same document reviewed on preview or draft. Combine with If-Match, expected_number, expected_date and expected_total.'),
  expected_number: z.string().regex(/^[\x20-\x7e]{1,20}$/).optional().describe('Require this exact Numero, including series and any leading zeros. A mismatch never advances the register.'),
  expected_date: civilDateSchema.optional().describe('Require this exact document date, including its year.'),
};
export const finalizeRequestSchema = z.strictObject({
  ...documentChecks,
  expected_total: z.string().regex(/^-?\d{1,11}\.\d{2}$/).optional().describe('A check (plan §3.8 guardrails): the ImportoTotaleDocumento you expect, as a decimal string. When the draft, derived again as of today, totals otherwise, nothing is numbered: `422 validation_failed`, item `total_mismatch` with the breakdown. Useful when the draft says `derivation_stale`.'),
}).meta({ id: 'InvoiceFinalizeRequest', description: 'Optional: a check before the invoice is numbered.', examples: [{ expected_total: '1042.00' }] });
export const reopenRequestSchema = z.object({
  reason: z.enum(['sdi_rejected']).optional().describe('`sdi_rejected`: SdI rejected the file of this live invoice that was downloaded (and sent by hand), so it was never issued and may be corrected. Required to reopen a live invoice whose file was downloaded; recorded in the audit trail.'),
}).meta({ id: 'InvoiceReopenRequest', description: 'Optional: why a finalized invoice is reopened.', examples: [{ reason: 'sdi_rejected' }] });
