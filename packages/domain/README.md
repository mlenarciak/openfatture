# @openfatture/domain

[Italiano](README.it.md)

The fiscal vocabulary of OpenFatture: pure TypeScript with no I/O, usable in the browser and in Node. This page covers the domain core (PR-03), the parties, legal forms, fiscal profiles, developer presets and sanitiser (PR-08), and the invoice engine, rule packs and uncertainty register (PR-09). The older cents-based invoice helpers now live in `src/legacy.ts`. They still back the current `/api` and the demo, are re-exported unchanged from the package root, and are marked `@deprecated`.

## Code lists (`src/codes`)

TipoDocumento, Natura, RegimeFiscale, TipoCassa, TipoRitenuta, CausalePagamento, ModalitaPagamento, CondizioniPagamento, EsigibilitaIVA, SocioUnico, StatoLiquidazione, and the AltriDatiGestionali `TipoDato` values that have a legal meaning. Each list has:

- `xxxAllCodes`: every known code, retired ones included, for reading existing documents;
- `xxxCodes` and `xxxSchema` (a Zod enum): the codes any issuer may use with no further context. They leave out retired codes and the codes that are date-gated or restricted to one kind of issuer (RF21);
- `xxxList`: entries with IT/EN labels, the verbatim XSD documentation, and the `status`, `retired`, `available_from` and `restricted_to` fields;
- `codeLists`: every list by id, for `GET /v1/meta/codes/{list}`.

AltriDatiGestionali has no `xxxSchema`: `TipoDato` is free text in the XSD (`String10Type`), so its list documents the values that have a legal meaning, and other values stay valid.

`issuableCodes(list, context)` and `issuableCodeSchema(list, context)` take an `IssueContext`: `reception_date` (the expected SdI reception date, validated), `third_sector_entity` (default `false`) and `max_xsd_version` (the highest XSD version the target adapter emits). The schemas report `code_retired`, `code_not_issuable` or `invalid_code` as the issue message; `findCode` gives the SdI error and the reason of a retired code.

Product rules built into the data:

- The generic Natura codes N2, N3 and N6 are retired. SdI rejects them with error 00445.
- CausalePagamento `Z` is retired (invoices from 2021 use `ZO`). The CausalePagamento descriptions are flagged `label_confidence: 'U'`.
- RF21 comes from XSD 1.2.4. It is not in `regimeFiscaleCodes` or `regimeFiscaleSchema`. It is issuable only with a context where SdI receives the document on or after 2027-01-11, the issuer is a third-sector entity, and the adapter emits XSD 1.2.4 or later. It is never the forfettario regime, which is RF19.

Edit `scripts/code-lists.source.ts` and run `npm run codes:gen` to regenerate the lists. The generator verifies the pinned SHA-256 digests of the 1.2.3 and 1.2.4 schemas and the complete set of values for each generated list. `xsd_documentation` retains the initial wording of each code. Optional `xsd_updates` entries give the new wording, revision and effective date. `npm run codes:check` and unit tests detect drift.

## Money (`src/money.ts`)

Decimal strings only. JSON numbers are rejected with `invalid_decimal`. The accepted patterns:

| Kind | Pattern | Internal scale |
| --- | --- | --- |
| `amount` | `^-?\d{1,11}\.\d{2}$` | 1e2 |
| `unit_price` | `^-?\d{1,11}(\.\d{1,8})?$` | 1e8 |
| `quantity` | `^\d{1,12}(\.\d{1,8})?$` | 1e8 |
| `percentage` | `^\d{1,3}\.\d{2}$`, at most `100.00` | 1e2 |

- **Canonical form.** `canonicalizeDecimal` removes leading zeros and negative zero, and keeps at least two decimals with no trailing zeros after the second. So `"1500"`, `"1500.0"` and `"1500.00"` all become `"1500.00"`.
- **Arithmetic.** All arithmetic uses BigInt. `rescale`, `roundToAmount` and `applyPercentage` round half-up for positive values and half away from zero for negative values, so `-0.005` becomes `-0.01`.
- **Validation.** `parseDecimal` is the strict wire parser. Its reasons are `not_a_string`, `pattern`, `too_many_decimals` and `out_of_range`. `isValidDecimal` accepts every wire form. `isDecimal` is true only for the canonical form, so always fingerprint `canonicalizeDecimal(value)`.
- **Display and input.** `formatDecimal` and `formatEuro` display values (`1.500,00` in Italian, `1,500.00` in English). `parseLocalizedDecimal` is the lenient parser for the web app, and it reads back what `formatEuro` writes, negative values included. It never rounds: too many decimals is an error. Its separator rules, for Italian (English swaps `.` and `,`):
  - spaces and one `€` or `EUR` before or after the sign, or at the end, are ignored;
  - thousands grouping is a first group of 1–3 digits that does not start with `0`, then groups of three. So `0.500` is always 0.5, and `0.500,00` is an error;
  - with a decimal comma, dots may only group the integer part (`1.500,25`);
  - without a comma, two or more groups are grouping (`1.234.567`), and any other single dot is a decimal point (`1.5`, `1500.25`);
  - a single group such as `1.500` is grouping (1500) for amounts and percentages. For unit prices and quantities, which can have three decimals, it is `ambiguous`: the result carries both readings in `candidates` (`1500.00` and `1.50`), so the editor can ask;
  - input longer than 64 characters is `too_long`.

## Identifiers (`src/identifiers.ts`)

The checks are syntactic only: SdI checks the tax registry (errors 00305 and 00306).

- **Partita IVA and 11-digit codice fiscale:** the check digit.
- **16-character codice fiscale:** the check character, with omocodia. The result decodes sex, birth date and the Belfiore code.
- **IBAN:** mod-97, plus the CIN for IT and SM IBANs.
- **CAP and province:** CAP and the province pattern are blocking. The province list is advisory.

The checksum-valid placeholder `00000000000` (matricola `0000000`, never assigned) is rejected with reason `placeholder`.

`createSyntheticIdentifiers(seed)` generates deterministic, checksum-valid values for fixtures and developer sandboxes. Each value carries a synthetic marker:

- personal codes start with `XXX`, which no real surname produces;
- the Partita IVA and the 11-digit codice fiscale use the office code `199` (`SYNTHETIC_PIVA_OFFICE`). AdE assigns only 001–100, 120, 121, 888 and 999, so a synthetic number cannot be a registered one. `isSyntheticPartitaIva` checks the marker.

Synthetic identities still stay in test mode.

## Civil dates (`src/civil-date.ts`)

Fiscal dates are `YYYY-MM-DD` in Europe/Rome. Use `todayInRome(now)`, never `new Date().toISOString().slice(0, 10)`: the UTC date is still "yesterday" between 00:00 and 01:00 Italian time (02:00 in summer). `addDays`, `addMonths` and `daysBetween` are calendar arithmetic that does not depend on the host time zone.

## Parties (`src/parties.ts`)

`partySchema` is a Zod union on `type`, for customers and other counterparties:

| `type` | Identity | Delivery | `is_withholding_agent` default |
| --- | --- | --- | --- |
| `it_business` | `name`, `vat_number` (checksum, no `IT` prefix), optional `tax_code` | exactly one of `{ recipient_code }` (7 characters), `{ pec }` or `{ none: true }` (the default, `0000000`) | `true` |
| `it_entity` | `name`, an 11-digit entity `tax_code`, no VAT number (condominium, association, other body) | as above | `true` |
| `it_individual` | `first_name`, `last_name`, a 16-character `tax_code` | `0000000`; `courtesy_copy` defaults to `true` | `false` (no field) |
| `foreign_business` | `name`, `country` (not `IT`), `tax_id` (at most 28 characters; an EU VAT number without its country prefix) | `XXXXXXX` | `false` (no field) |
| `foreign_individual` | `first_name`, `last_name`, `country`, **optional** `tax_id` | `XXXXXXX` | `false` (no field) |
| `public_administration` | `name`, entity `tax_code`, 6-character `office_code`, optional `cig` and `cup` | IPA office | `true` |

- `isWithholdingAgent(party)` returns the party's own flag, else `WITHHOLDING_AGENT_DEFAULTS[type]`. The flag can be set to `false`, for example for a forfettario customer, who withholds nothing.
- A foreign consumer without `tax_id` is valid. The derivation uses the company's `foreign_consumer_placeholder` instead and warns (U-22). The `tax_id` fills IdCodice; the consumer's CodiceFiscale repeats it only when it fits `CodiceFiscaleType` (`[A-Z0-9]{11,16}`), as `foreignConsumerCodiceFiscale(value)` tells. The placeholder itself must fit it.
- Every party except a public administration may have an `email` and a `courtesy_copy` flag. `courtesyCopyEnabled(party)` returns the flag, else `true` when SdI cannot reach a channel of the customer (`{ none: true }`, a private person, a foreign party).
- Identifiers are normalised (spaces removed, upper case) and never truncated. A recipient code of `0000000` or `XXXXXXX` is refused: use `{ none: true }` or a foreign party. An EU VAT number that repeats its country prefix (`DE123…` for country DE) is refused with reason `country_prefix`.
- A PEC must fit the XSD `EmailType` (ASCII letters, digits and the allowed symbols, no double or trailing dot, at most 256 characters); an SdI mailbox (`sdiXX@pec.fatturapa.it`, in any spelling) is refused (00330). A contact email fits `EmailContattiType` (7 to 256 characters).
- Each field reports its own issue and pointer: a wrong PEC gives `invalid_pec` at `/delivery/pec`, and `invalid_delivery` is only for zero or several channels.
- Text fields accept any Unicode, but must fit their FatturaPA element **after** the sanitiser: a name is checked against Denominazione (80 characters), Nome and Cognome (60), Indirizzo and Comune (60), NumeroCivico (8). Text that would lose letters with no Latin equivalent (Cyrillic, Greek, CJK) is refused with `text_unmappable`: write it in Latin characters. The schema keeps the text as typed; `sanitizeParty(party)` returns the projected party and the change report, with pointers such as `/address/street`.
- `italianAddressSchema` and `foreignAddressSchema` are the address shapes. The names `Address` and `Company` stay with the legacy exports.
- Every object is strict: an unknown key such as `vatNumber` is an error.

## Legal forms (`src/legal-forms.ts`)

`legalFormList` describes the eleven legal forms with IT/EN labels and four flags: `natural_person`, `registro_imprese` (REA and PEC required), `professional_allowed` (withholding and cassa allowed) and `professional_only`. The Registro Imprese forms are SRL, SRLS, SPA, SAPA, SNC, SAS and cooperative. A studio associato is professional with no REA; an association or other entity has no REA requirement.

## Company fiscal profile (`src/profile.ts`)

The profile has two tiers (UX-01):

- **invoice-critical** (`invoiceCriticalProfileSchema`, fields in `INVOICE_CRITICAL_FIELDS`): segment, legal form, regime, `activity_kind` (`professional` or `business`), identity, seat, REA, contacts, bank accounts, social security, the `forfettario` or `ordinario` settings, and `health_professional` (U-18: it decides whether SdI may be used for private patients). Onboarding collects only this, and asks the health question on Screen 2 when `healthQuestionPending(profile)` (a health cassa with no answer yet);
- **cockpit-critical** (`cockpit`, fields in `COCKPIT_FIELDS`): ATECO codes and coefficient, start date and start-up rate (`5.00`, `15.00` or `unknown`) with its attestation, the Gestione separata rate or the cassa contribution rate, linked parties, eligibility flags, collections so far, foreign suppliers and VIES. `pendingCockpitCards(profile)` lists the dashboard cards still to complete.

`companyFiscalProfileSchema` validates both tiers, as stored. **API handlers parse `companyFiscalProfileRequestSchema`**: there the start-up attestation carries only its `answers`, and the handler stores `attestStartupConditions(answers, { attested_by, attested_at, rules_version })` with the session's user and the active rule pack, so a client can never attest for someone else or backdate. All schemas apply the segment invariants of `profileIssues(profile)`, and each issue's code is the Zod issue message:

- forfettario ⇒ RF19 and an individual; ordinario ⇒ an individual; società ⇒ any other legal form;
- RF02 is recognised and refused with `regime.rf02.not_supported`. Other regimes give `regime.not_supported`, and RF21 is not accepted;
- REA and PEC are required only for the Registro Imprese forms, and a studio associato has no REA (`profile.rea.not_applicable`);
- a studio associato is professional: withholding and a cassa block are allowed. The profile's default withholding, the cassa block and the 4% INPS recharge are refused for businesses, in both regimes (withholding on agents' commissions, art. 25-bis DPR 600/1973, is set per invoice);
- an individual's withholding is RT01, never RT02 (a studio associato may use either);
- the cassa type follows the social-security scheme: TC22 for Gestione separata (the INPS 4% recharge, exactly `4.00`), or the enrolled cassa. The forfettario INPS recharge needs Gestione separata;
- the 5% start-up rate is refused when an attested condition is answered no;
- individuals and studi associati state their social-security scheme (`unknown` is allowed); with any bank account, exactly one must be marked default.

The [U] settings have no hidden defaults:

- `forfettarioSettings(partial)` fills the forfettario settings and lists each default it applied as a `defaults_applied` entry, in the package's one `DefaultApplied` shape (`pointer`, a stable `rule` ID such as `profile.forfettario.eu_services_nature`, the IT/EN `explanation`, `source_url`, `confidence`, plus the `value` and the register ID): U-05 `eu_services_nature`, U-19 `recharge_in_social_security_base`, U-20 `eu_services_reverse_charge_note`, U-23 `c67_on_business_invoices`;
- `profileUncertainSettings(profile)` lists every [U] setting in effect: U-03 (an absorbed stamp duty, forfettario or ordinario), U-13 (withholding causale), U-18 (the health flag) and U-22 (`foreign_consumer_placeholder`, which has no default) included.
- The ordinario settings have an optional `stamp_duty_policy` (`absorb` by default, or `charge_customer` for an N1 recharge line on exempt sales).
- `sanitizeProfileText(profile)` projects the issuer's name and seat (CedentePrestatore) like `sanitizeParty`, with pointers such as `/identity/name/denomination`.

## Developer presets (`src/presets.ts`)

`developerPresets` lists the four sandbox presets of the developer path, with IT/EN labels: forfettario professional, forfettario trader, SRL, and RF01 professional with RT01. `createPresetProfile(id, { seed })` returns a validated profile with a synthetic identity: the Partita IVA has the synthetic office code, a personal codice fiscale starts with `XXX`, names say "Sandbox" and emails end in `.invalid`. `isSyntheticProfile` checks the marker.

## Sanitiser (`src/sanitize.ts`)

`sanitizeText(value, field, { pointer, truncate, allow_unmappable })` projects text onto the charset of a FatturaPA element: BasicLatin, or BasicLatin plus Latin-1 for the `String*LatinType` elements. `FATTURAPA_TEXT_FIELDS` lists the elements with their limits. `sanitizeFields(value, paths)` does the same for several fields of an object.

- `’` → `'`, `“”` → `"`, `€` → `EUR`, `–—` → `-`, `…` → `...`, NBSP and the other Unicode spaces → space, a decomposed accent is composed (NFC), letters outside the charset lose their marks (`ś` → `s`, `Ł` → `L`), emoji and control and invisible characters are removed. Text is trimmed and runs of spaces collapse.
- Every change has a report entry: pointer, offset into the input as typed, original text, replacement, code points and reason. `changed` is true exactly when there is an entry.
- Letters with no Latin equivalent (Cyrillic, Greek, CJK) give `text_unmappable`, unless `allow_unmappable: true` records that the user accepted their removal.
- **It never truncates on its own.** Text still too long gives `text_too_long` (with `expanded: true` when sanitising made it longer, as `€` → `EUR` does); `truncate: true`, set after the user confirmed, cuts it at a character boundary with a `truncated` entry.
- **Identifiers are never changed** (Numero, NumeroREA, IdCodice): they are only checked.
- It is idempotent: a fast-check property checks `sanitize(sanitize(x)) = sanitize(x)` and that the result always fits the charset.

## Invoices (`src/invoice`)

The regime-aware engine behind drafts, previews and finalize (PR-09, PR-17). It is pure and deterministic: the API, the SDK preview, the CLI and the browser demo run the same code.

### Model (`model.ts`)

- `invoiceInputSchema` is the **canonical input**, what a client writes (and what `invoiceToInput` returns). It is strict, and its JSON Schema is the one the OpenAPI and SDK request types come from. The request body may also be an `Invoice` sent back (see Round trips): `derive()` strips its output-only fields before it applies the schema, so an API handler passes the raw body to `derive()` and never validates it with `invoiceInputSchema` itself. The canonical input has:
  - `type` (`invoice`, `credit_note`, `debit_note`) and `document_type` (TD01, TD24, TD04, TD05);
  - the customer (a saved `cus_…` or an inline party), `date`, `series` (1 to 10 letters, digits, `_` or `-`) and `lines`;
  - the per-invoice `overrides`: `stamp_duty.charge_customer`, `social_security.recharge` and an explicit `withholding` (RF01: it replaces the professional's default, one entry per type; `[]` for none), with the same shape as `Invoice.overrides`;
  - `expected_total` (a request-only check, never stored), `payment`, `notes`, `related_document`, the typed `references` and `altri_dati_gestionali`;
  - `fatturapa_overrides`, an allowlist (any other block is `override_path_not_allowed`). The blocks are typed with the XML renderer (PR-13); until then a block is refused with `derivation.feature_pending`.
- Amounts are decimal strings. `unit_price` may be negative (an advance deduction or a discount line). A zero-rate line needs a Natura (00400), and a positive rate refuses one (00401).
- Limits: at most 500 lines, and 256 KB of JSON for the document (its canonical input), else `invoice_too_large`. A request is refused before parsing above 512 KB.
- `Invoice` is the derived document.
  - Each line has its `PrezzoTotale` (`amount`), `vat_source`, `counts_as_revenue` and `withholding` (true when it is in the withholding base, DettaglioLinee/Ritenuta = SI; false otherwise, on every line). Derived lines carry `derived: true` and `derived_by`.
  - `notes[]` holds the derived diciture, then the client's notes as written; each note has its `causale` elements (sanitised to Latin-1, at most 200 characters each).
  - The invoice also has `customer` (as the input gave it) and `customer_details`, `social_security[]`, `withholding_taxes[]` (type, rate, base, amount, causale), `stamp_duty`, `vat_summary[]`, `totals` with the signed `revenue_effect` and `amount_payable` (ImportoPagamento = total − withholding), `delivery`, `customer_tax_ids`, `sdi_blocked`, `issuer_rea`, `overrides`, `rules_version` and `derivation_fingerprint`.

#### Round trips (JSON Merge Patch, API-02)

- `invoiceToInput(invoice)` gives the **canonical input**: only what a client writes. Derived lines and notes are left out, a defaulted `vat` is left out (so it follows a profile change), and the date is left out when it was today's. Apply a Merge Patch to it.
- The `Invoice` itself is accepted too (a GET representation, or a Merge Patch applied to it). `derive()` strips derived lines and notes with a `line.derived_stripped` warning, and ignores the output-only fields (`INVOICE_OUTPUT_FIELDS`, `LINE_OUTPUT_FIELDS`, a note's `causale`, `payment.amount`). A line's `amount`, `counts_as_revenue` or `withholding` that differs from the computed one gets `line.output_field_ignored`. The withholding base is not editable per line: use `overrides.withholding`.
- **A value you send always wins.** A `vat` or `date` is explicit, unless its round-trip marker (`vat_source: 'default' | 'regime'`, `date_source: 'today'`) says it was defaulted and it still equals the default. So an edited VAT rate or date is never replaced, and a refused VAT (for example 22% on a forfettario line) is kept, so it is refused again.
  - A forfettario line marked `regime` floats when its VAT is a regime VAT of the customer the representation was derived for (its `customer_details`) or of the current one: N2.2, and N2.1 too for an EU business (U-05). So a draft sent back follows a change of customer (IT, EU, outside the EU) or of U-05, as the canonical input does. To keep a different Natura on such a line, send `vat_source: 'input'`.
- Both ways derive to the same invoice: `derive(derive(x)) = derive(x)`, checked by a fast-check property.
- **Except for a floating date on a later day.** A draft dated today (`date_source: 'today'`) follows today only while its date is still today. Sent back on a later day, the representation keeps its old date, now fixed (`date_source: 'input'`), with a `date.pinned` warning, because an unchanged old date and a date the client edited look the same. `invoiceToInput()` leaves the date out, so the canonical input is dated the new today. To keep a draft floating, patch the canonical input, or remove `date` from the representation.

### Totals (`totals.ts`)

These are the SdI algorithms, with zero tolerance:

- `lineTotal` applies the discount blocks in order on the running unit price. An amount is subtracted, a percentage cascades, and a block with both counts only its amount. The arithmetic is exact BigInt, and the result is rounded once, half away from zero. It reproduces the three worked examples of the Elenco controlli 2.1.
- `summarizeVat` groups by (rate, Natura, esigibilità) and computes Imposta; a group with a Natura is split by legal reference too. A DatiRiepilogo holds one RiferimentoNormativo, which Allegato A requires for the Natura operations, so lines of one Natura that cite different norms get a summary each, and a client line with no norm is never filed under another's (an RF01 stamp-duty recharge in N2.2, which has none of its own, takes the first norm a client line of its Natura cites). References compare as the XML prints them (after sanitising). SdI accepts several summaries per rate: 00419 asks for at least one, and 00422 sums ImponibileImporto over all of them. A taxable rate (without a Natura) keeps one summary, so Imposta is rounded once per rate, with the first norm a line gives (`vat.legal_reference_not_in_summary` warns about another). A cassa block on fees under several norms is shared among their summaries pro rata to the fees (`prorate`, to the cent).
- `invoiceTotals` adds the stamp duty once (through its derived line) and never subtracts withholding from the total.

### Derivation (`derive.ts`)

`derive(input, { profile, customer, rules, today, settings, adapter, series })` returns `{ invoice, defaults_applied, warnings, errors }`. `rules` is `IT_RULE_PACKS` (or one pack): `derive()` uses the pack covering the date it derives. It runs a fixed evaluation order:

1. lines and their totals;
2. social security on the lines that are revenue (a traceable analytic reimbursement is not);
3. the stamp-duty trigger. A recharge line (U-06) always counts, as in AdE's elenco B; a cassa block counts when U-04 includes it;
4. the recharge line (never by default on a credit note: every amount there is a credit to the customer, so the note's own duty stays with the issuer, U-14);
5. the final social security, which includes the recharge line when U-19 says so;
6. riepilogo and totals;
7. withholding (RF01);
8. the `expected_total` check (`total_mismatch` with the breakdown).

What it derives:

- **Forfettario (RF19):** every line is 0% with Natura N2.2.
  - An explicit N1 (with its legal reference) is kept, and N2.1 for a foreign customer. N2.1 for an Italian customer is `regime.rf19.nature_requires_foreign_customer`. A positive VAT rate is `regime.rf19.vat_forbidden`, and any withholding is `regime.rf19.withholding_forbidden`.
  - The wording comes from the rule pack by invoice date. The c. 67 wording goes on professionals' invoices, and on business invoices too unless U-23 is off (recorded either way). From 2027-01-01, the U-01 choice keeps the 2026 wording by default, with a single company banner.
  - The INPS 4% recharge is a TC22 cassa block, or a line with U-06. A cassa integrativo uses the profile rate.
  - The stamp duty: a recharge line in N2.2 (N1 with U-02), or absorbed (U-03: not in the total).
  - Analytic reimbursements paid by traceable means stay out of revenue and of the recharge base.
  - A health professional invoicing a private patient gets `sdi_blocked` (`paper_health`). With a health cassa and the health question unanswered, an invoice to a private patient is `delivery.health_question_pending` (U-18).
  - A foreign consumer with no tax ID gets the company's U-22 placeholder.
  - Delivery codes: a channel code, `0000000` or `XXXXXXX`.
  - The recharge or cassa follows the Natura of the services it is charged on: one block per Natura (N2.2, or N2.1), and an explicit N1 line counts in the regime's block, as before.
  - **Services to a business in another EU country** (`advisories-eu.ts`, FISC-04), by a professional: every defaulted line takes the profile's `eu_services_nature` (N2.2 by default, N2.1 selectable: U-05), and so does the recharge or cassa charged on those lines; a block in the U-05 Natura records it too. The stamp-duty recharge line keeps its U-02 Natura (N2.2 or N1) even when U-05 is N2.1. An N2.1 riepilogo cites art. 7-ter DPR 633/1972 (`eu_services_riferimento_normativo` of the rule pack) instead of the regime. A third Causale "Inversione contabile" is printed unless `eu_services_reverse_charge_note` is off (U-20, reviewer-unverified; recorded either way). `validateL3` adds the VIES registration advisory (unless `cockpit.vies_registered` is true; "register first" when it is false) and the Intrastat services advisory. A business-activity forfettario gets none of this: its invoice is refused (below).
- **RF01** (`derive-rf01.ts`): the profile's default rate and esigibilità, Natura on zero-rate lines, and the stamp duty per the profile's `stamp_duty_policy` (absorbed by default; an N1 recharge line when charged). Also (PR-17):
  - **Withholding** (FISC-03) only when the activity is professional (a studio associato always is) **and** the customer is a withholding agent: its `is_withholding_agent`, else the default of its type (`it_business`, `it_entity` such as a condominium, and PA yes; `it_individual` and foreign parties no). Type (RT01/RT02), rate and CausalePagamento come from `ordinario.withholding` (the causale is U-13, default `A`). A sole trader never gets a default withholding. A professional who invoices a withholding agent with no withholding in the profile gets `withholding.not_configured`.
  - The **base** is the fees: the client's lines that are revenue, without excluded amounts (N1), traceable analytic reimbursements and the stamp-duty recharge, plus a cassa block with Ritenuta = SI. Those lines carry `withholding: true`. `ImportoTotaleDocumento` is not reduced; `totals.amount_payable` and `payment.amount` (ImportoPagamento) are the total minus the withholding. With no fee (only N1 amounts or traceable reimbursements) there is no DatiRitenuta and no cassa block (`withholding.no_fees` in `defaults_applied`).
  - `overrides.withholding` replaces the default for one invoice: for example an agent's commissions (each entry's rate applies to the whole base, so give the effective rate for a reduced base), or `[]` for none. Each rate is above 0 (`invalid_rate_zero`), one entry per type (`withholding.duplicate_type`). The type must fit the issuer (`withholding.type_mismatch`: RT01 for a natural person, RT02 for a company with legal personality or a cooperative; `withholding.type_unusual` for RT01 on a partnership, an association or another entity; a studio associato may use either). Toward a customer that is not a withholding agent it gets `withholding.override_customer_not_agent`, with no fee `withholding.no_fees`, and a withholding above the document total is `withholding.exceeds_total`.
  - The **professional's cassa** (`ordinario.cassa`, or TC22 for the 4% INPS recharge): one DatiCassaPrevidenziale block per VAT rate and Natura of the fees, at the profile rate. With a withholding on the invoice, `Ritenuta = SI` on the block: always for the TC22 recharge, which is part of the fee; for an order cassa's contributo integrativo only with `withholding_on_cassa`. `overrides.social_security.recharge: false` turns it off; `true` requires it, and without `ordinario.cassa` it is `social_security.recharge_not_available` (`reason: 'rf01_profile'`, `profile_pointer: '/ordinario/cassa'`): add the cassa or the 4% INPS recharge in the profile first. Unlike RF19, `true` never adds a recharge the profile does not have.
  - **REA:** `issuer_rea` comes from the profile; a legal form in the Registro delle Imprese without one is `profile.rea.required`. A studio associato never carries one.
  - **Reverse charge (N6.x):** only toward an Italian business (`it_business`), which self-assesses the VAT; any other customer is `vat.reverse_charge_customer_not_taxable`. The line's `legal_reference` (the norm, for the riepilogo RiferimentoNormativo) is required (`vat.reverse_charge_reference_required`: the example norm comes from the rule pack by invoice date, and from 2027 the message names no DPR 633/1972 article, `reason: 'tu_iva'`), and the invoice gets the "Inversione contabile" Causale, whose `source_url` comes from the rule pack. An N6.x group with EsigibilitaIVA S is refused (00420).
- **Not derived yet, refused with `derivation.feature_pending`** (`params.feature`, `params.planned_in`: a PR ID such as `PR-13`, or a backlog item of the roadmap §8.3 such as `BL-01`):
  - a business-activity forfettario's invoice to an EU business (`rf19_eu_b2b_business`, BL-01: goods and services carry different annotations, and the engine cannot tell them apart yet);
  - an RF01 line with no VAT toward a business abroad (`rf01_foreign_business_vat`, BL-02, at `/lines/{i}/vat`): services are usually not subject (N2.1) and goods to an EU business non-taxable (N3.2), never the profile rate, so give the line's VAT;
  - verbatim `fatturapa_overrides` (PR-13).
- A TD01 or TD24 total must be greater than 0 (`total_not_positive`). A total beyond 11 integer digits is `totals.amount_out_of_range`: `derive()` never throws on a schema-valid input.
- `solveTargetTotal(input, context, target)` solves for the unit price of a single-line draft (the reverse calculator). It parses the input once and probes only the totals; `ok` is true only when the solved invoice has no errors. Otherwise it returns `target_total_unreachable` with the nearest totals, or the first error.
- `isDerivationStale(invoice, context)` is true when the profile, customer, rule pack, register choices or `rules_version` (the SdI rule set of today plus the adapter's allowance) changed since the derivation, or when a draft dated today is read on a later day.

#### Using `derive()`

```ts
import { derive, invoiceToInput, IT_RULE_PACKS, todayInRome } from '@openfatture/domain';

const context = { profile, customer, rules: IT_RULE_PACKS, today: todayInRome(), settings, adapter: 'aruba' as const };
const { invoice, errors, warnings, defaults_applied } = derive(request, context);
if (errors.length > 0) { /* 422: errors[] with code, message {it, en}, pointer, target, params */ }
// A later edit: apply the Merge Patch to the canonical input (or to the invoice itself) and derive again.
const edited = derive(applyMergePatch(invoiceToInput(invoice!), patch), context);
```

- Each issue has `pointer` into `target`: `input` (the request, with the client's own line and note indices, derived ones included), `invoice` (derived output such as `/stamp_duty/applies`) or `profile` (for example `/ordinario/withholding`). An input issue whose fix is in the profile names it in `params.profile_pointer`. Rules with a FatturaPA element carry `fatturapa_path`.
- `display: 'company_banner'` (the 2027 wording, U-01) is shown once per company and dismissible, never on each invoice; every other issue is `inline`.
- `defaults_applied` pointers point into the invoice.

### Advisories and explanations (`validate-l3.ts`, `explain.ts`)

- `validateL3` gives errors for a date in the future (00403), a date in another year than the series, and a credit or debit note with no related invoice. It gives warnings for:
  - `numbering.date_order` (U-24);
  - transmission deadlines, counted from today plus the adapter's latency allowance;
  - an absorbed or social-security-triggered stamp duty;
  - N1 lines;
  - the forfettario revenue-cap and immediate-exit thresholds;
  - a forfettario's services to an EU business: VIES registration and the Intrastat services list; a Natura (N2.2 or N2.1) a line sets itself raises U-05 too (`fiscal.uncertain_default` with `reason: 'line_choice'`, at the line's Natura), unless a default already raised it; once U-05 is verified, only a line that departs from the profile's Natura warns (`reason: 'line_differs'`);
  - the health block;
  - the 2027 wording banner;
  - every other [U] default or non-default choice (for example U-01 `dual_citation` or U-04 `exclude`), until the commercialista marks it verified. Only U-04's default, whose guard is the explanation, stays quiet unless it decides the outcome;
  - the revenue thresholds count the cassa integrativo per U-07;
  - the advisory sums (the stamp-duty line base, this invoice's revenue, the year's collections) are exact and have no 11-digit limit, since they are not FatturaPA fields, so `validateL3` never throws on a derived invoice. Their `params` can be longer than an amount.
- Every entry of `defaults_applied` has `pointer`, `rule`, an IT/EN `explanation`, `source_url` and `confidence`. A [U] default also has its register ID and the `setting` in effect (`value`, `is_default`, `verified_by_accountant`), and its explanation is the one of the option in effect, so a non-default choice is never explained as the default. `explainDefaults(defaults, locale)` prints them.

### Uncertainty register (`uncertainty.ts`)

`UNCERTAINTY_REGISTER` is the plan's §3.9 as data: U-01 to U-25. Each item has an IT/EN title, default and guard, the setting, who can settle it, and the sources.

- A setting lives either in the fiscal profile (for example U-19 at `/forfettario/recharge_in_social_security_base`) or in the company's register choices (U-01, U-02, U-03, U-04, U-06, U-07, U-10, U-14, U-24). U-03 asks whether an absorbed duty is in the total: only `not_included` is implemented, and who bears the duty is the profile's `stamp_duty_policy`.
- `uncertaintyChoicesSchema` validates the choices and the "verificato dal commercialista" toggles. `resolveRegisterSetting` gives the value in effect.

## Rule packs (`rules/IT`, `src/rule-pack.ts`)

`IT_2026` and `IT_2027` are typed data. Each parameter has `value`, `effective_from`, `effective_to`, `source_url`, `confidence` (V, S, U, or P for pending) and `last_reviewed`. `rulePackFor(date)` picks the pack by invoice date.

- The packs hold:
  - the forfettario thresholds, tax rates, ATECO 2007 coefficient groups (`coefficientGroupFor`) and F24 codes;
  - the 2026 INPS rates and amounts;
  - the stamp duty: 2 euro above 77.47, the trigger natures, the excluded document types, the quarter deadlines, the 5,000 euro deferral and the F24 codes;
  - the wording by date;
  - the SdI rule set and XSD by expected reception date (`sdiRuleSetFor`: 1.8.5 and XSD 1.2.4 from 2027-01-11);
  - the adapter latency allowances (Aruba 2 days, PEC 1, manual 0);
  - the deadline calendar.
- The 2027 pack has the law in force: an employment-income cap of 30,000 euro and the TUIR references. The DDL Bilancio 2027 values are **absent**: they are listed under `pending` (U-16) with no value, until publication in the Gazzetta Ufficiale. INPS 2027 amounts are absent until INPS publishes them.
- A change to a pack is a rule-pack PR, never a hot-fix (ADR-0014).

## Issue messages (`src/issues.ts`)

`DOMAIN_ISSUES` holds an IT and an EN message for every rule code that parties, profiles and the sanitiser raise, with the source and the SdI error where there is one, plus generic codes for structural problems (`required`, `unknown_field`, `invalid_option`, `invalid_type`, …) and the PR-03 codes (`invalid_decimal`, `invalid_code`, `code_not_issuable`, `code_retired`, `invalid_date`), and the invoice engine's codes (PR-09). Some codes have a more precise message per `params.reason`. `toDomainIssue(zodIssue)` turns any issue of these schemas into `{ code, pointer, message, params, source_url, sdi_code }`, so no raw Zod text reaches a user; `domainIssueMessage(code, locale, reason)` looks a message up.

## Tests

Run `npm test -w @openfatture/domain`. The suite uses vitest, plus fast-check properties for money round-trips, canonicalisation idempotence, rounding symmetry, synthetic identifiers, the EU summer-time rule, sanitiser idempotence and the developer presets. The invoice engine has golden tables for the plan's acceptance cases, a `defaults_applied` snapshot, and fast-check properties for derivation idempotence (`derive(derive(x)) = derive(x)`), the riepilogo sums (00421/00422) and the rounding symmetry of negative lines.
