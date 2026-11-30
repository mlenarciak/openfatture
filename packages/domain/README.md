# @openfatture/domain

[Italiano](README.it.md)

The fiscal vocabulary of OpenFatture: pure TypeScript with no I/O, usable in the browser and in Node. This page covers the domain core added in PR-03. The older invoice helpers in `src/index.ts` still back the current `/api` and are unchanged.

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

## Tests

Run `npm test -w @openfatture/domain`. The suite uses vitest, plus fast-check properties for money round-trips, canonicalisation idempotence, rounding symmetry, synthetic identifiers and the EU summer-time rule.
