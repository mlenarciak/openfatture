# @openfatture/domain

[Italiano](README.it.md)

The fiscal vocabulary of OpenFatture: pure TypeScript with no I/O, usable in the browser and in Node. This page covers the domain core (PR-03) and the parties, legal forms, fiscal profiles, developer presets and sanitiser (PR-08). The older cents-based invoice helpers now live in `src/legacy.ts`. They still back the current `/api` and the demo, are re-exported unchanged from the package root, and are marked `@deprecated`.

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

The files are **generated**. Do not edit them by hand: change `scripts/code-lists.source.ts`, then run `npm run codes:gen`. The generator checks the sha256 of `docs/references/fatturapa/Schema_VFPR12_v1.2.3.xsd` against `sources.json`. It fails when an XSD value has no labels, or when a label belongs to an unknown code. `npm run codes:check` and the unit tests fail when the committed files drift from the XSD.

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
| `it_business` | `name`, `vat_number` (checksum, no `IT` prefix), optional `tax_code` | `{ recipient_code }` (7 characters), `{ pec }` or `{ none: true }` (the default, `0000000`) | `true` |
| `it_entity` | `name`, an 11-digit entity `tax_code`, no VAT number (condominium, association, other body) | as above | `true` |
| `it_individual` | `first_name`, `last_name`, a 16-character `tax_code` | `0000000`; `courtesy_copy` defaults to `true` | `false` (no field) |
| `foreign_business` | `name`, `country` (not `IT`), `tax_id` (at most 28 characters) | `XXXXXXX` | `false` (no field) |
| `foreign_individual` | `first_name`, `last_name`, `country`, **optional** `tax_id` | `XXXXXXX` | `false` (no field) |
| `public_administration` | `name`, entity `tax_code`, 6-character `office_code`, optional `cig` and `cup` | IPA office | `true` |

- `isWithholdingAgent(party)` returns the party's own flag, else `WITHHOLDING_AGENT_DEFAULTS[type]`. The flag can be set to `false`, for example for a forfettario customer, who withholds nothing.
- A foreign consumer without `tax_id` is valid. The derivation uses the company's `foreign_consumer_placeholder` instead and warns (U-22).
- Identifiers are normalised (spaces removed, upper case) and never truncated. A recipient code of `0000000` or `XXXXXXX` is refused: use `{ none: true }` or a foreign party. A PEC at an SdI mailbox (`sdiXX@pec.fatturapa.it`) is refused (00330).
- Text fields accept any Unicode, but must fit their FatturaPA element **after** the sanitiser: a name is checked against Denominazione (80 characters), Nome and Cognome (60), Indirizzo and Comune (60), NumeroCivico (8). The schema keeps the text as typed; `sanitizeParty(party)` returns the projected party and the change report, with pointers such as `/address/street`.
- `italianAddressSchema` and `foreignAddressSchema` are the address shapes. The names `Address` and `Company` stay with the legacy exports.
- Every object is strict: an unknown key such as `vatNumber` is an error.

## Legal forms (`src/legal-forms.ts`)

`legalFormList` describes the eleven legal forms with IT/EN labels and four flags: `natural_person`, `registro_imprese` (REA and PEC required), `professional_allowed` (withholding and cassa allowed) and `professional_only`. The Registro Imprese forms are SRL, SRLS, SPA, SAPA, SNC, SAS and cooperative. A studio associato is professional with no REA; an association or other entity has no REA requirement.

## Company fiscal profile (`src/profile.ts`)

The profile has two tiers (UX-01):

- **invoice-critical** (`invoiceCriticalProfileSchema`, fields in `INVOICE_CRITICAL_FIELDS`): segment, legal form, regime, `activity_kind` (`professional` or `business`), identity, seat, REA, contacts, bank accounts, social security, and the `forfettario` or `ordinario` settings. Onboarding collects only this;
- **cockpit-critical** (`cockpit`, fields in `COCKPIT_FIELDS`): ATECO codes and coefficient, start date and start-up rate with its attestation, Gestione separata rate, health flag, linked parties, eligibility flags, collections so far, foreign suppliers and VIES. `pendingCockpitCards(profile)` lists the dashboard cards still to complete.

`companyFiscalProfileSchema` validates both tiers. Both schemas apply the segment invariants of `profileIssues(profile)`, and each issue's code is the Zod issue message:

- forfettario ⇒ RF19 and an individual; ordinario ⇒ an individual; società ⇒ any other legal form;
- RF02 is recognised and refused with `regime.rf02.not_supported`. Other regimes give `regime.not_supported`, and RF21 is not accepted;
- REA and PEC are required only for the Registro Imprese forms;
- a studio associato is professional: withholding and a cassa block are allowed. Withholding and the cassa block are refused for businesses;
- the cassa type follows the social-security scheme: TC22 for Gestione separata (the INPS 4% recharge), or the enrolled cassa. The forfettario INPS recharge needs Gestione separata;
- individuals and studi associati state their social-security scheme (`unknown` is allowed); with several bank accounts, exactly one is the default.

The [U] settings have no hidden defaults:

- `forfettarioSettings(partial)` fills the forfettario settings and lists each default it applied, with its register ID: U-05 `eu_services_nature`, U-19 `recharge_in_social_security_base`, U-20 `eu_services_reverse_charge_note`, U-23 `c67_on_business_invoices`;
- `profileUncertainSettings(profile)` lists every [U] setting in effect, U-13 (withholding causale) and U-22 (`foreign_consumer_placeholder`, which has no default) included.

## Developer presets (`src/presets.ts`)

`developerPresets` lists the four sandbox presets of the developer path, with IT/EN labels: forfettario professional, forfettario trader, SRL, and RF01 professional with RT01. `createPresetProfile(id, { seed })` returns a validated profile with a synthetic identity: the Partita IVA has the synthetic office code, a personal codice fiscale starts with `XXX`, names say "Sandbox" and emails end in `.invalid`. `isSyntheticProfile` checks the marker.

## Sanitiser (`src/sanitize.ts`)

`sanitizeText(value, field, { pointer, truncate })` projects text onto the charset of a FatturaPA element: BasicLatin, or BasicLatin plus Latin-1 for the `String*LatinType` elements. `FATTURAPA_TEXT_FIELDS` lists the elements with their limits.

- `’` → `'`, `“”` → `"`, `€` → `EUR`, `–—` → `-`, `…` → `...`, NBSP and the other Unicode spaces → space, letters outside the charset lose their marks (`ś` → `s`, `Ł` → `L`), emoji and control and invisible characters are removed. Text is trimmed and runs of spaces collapse.
- Every change has a report entry: pointer, offset, original text, replacement, code points and reason.
- **It never truncates on its own.** Text still too long gives `text_too_long`; `truncate: true`, set after the user confirmed, cuts it with a `truncated` entry.
- **Identifiers are never changed** (Numero, NumeroREA, IdCodice): they are only checked.
- It is idempotent: a fast-check property checks `sanitize(sanitize(x)) = sanitize(x)` and that the result always fits the charset.

## Issue messages (`src/issues.ts`)

`DOMAIN_ISSUES` holds an IT and an EN message for every issue code that parties, profiles and the sanitiser raise, with the source and the SdI error where there is one. `domainIssueMessage(code, locale)` looks one up.

## Tests

Run `npm test -w @openfatture/domain`. The suite uses vitest, plus fast-check properties for money round-trips, canonicalisation idempotence, rounding symmetry, synthetic identifiers, the EU summer-time rule, sanitiser idempotence and the developer presets.
