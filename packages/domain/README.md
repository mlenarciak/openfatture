# @openfatture/domain

[Italiano](README.it.md)

The fiscal vocabulary of OpenFatture: pure TypeScript with no I/O, usable in the browser and in Node. This page covers the domain core added in PR-03. The older invoice helpers in `src/index.ts` still back the current `/api` and are unchanged.

## Code lists (`src/codes`)

TipoDocumento, Natura, RegimeFiscale, TipoCassa, TipoRitenuta, CausalePagamento, ModalitaPagamento, CondizioniPagamento, EsigibilitaIVA, SocioUnico, StatoLiquidazione, and the AltriDatiGestionali `TipoDato` values that have a legal meaning. Each list has:

- `xxxAllCodes`: every known code, retired ones included, for reading existing documents;
- `xxxCodes` and `xxxSchema` (a Zod enum): the codes that may be issued;
- `xxxList`: entries with IT/EN labels, the verbatim XSD documentation, and the `status`, `retired`, `available_from` and `restricted_to` fields;
- `codeLists`: every list by id, for `GET /v1/meta/codes/{list}`.

Product rules built into the data:

- The generic Natura codes N2, N3 and N6 are retired. SdI rejects them with error 00445.
- CausalePagamento `Z` is retired (invoices from 2021 use `ZO`). The CausalePagamento descriptions are flagged `label_confidence: 'U'`.
- RF21 comes from XSD 1.2.4. It is accepted only for documents SdI receives on or after 2027-01-11 (`isCodeIssuableOn`, `issuableCodes`) and only for third-sector entities. It is never the forfettario regime, which is RF19.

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
- **Display and input.** `formatDecimal` and `formatEuro` display values (`1.500,00` in Italian, `1,500.00` in English). `parseLocalizedDecimal` is the lenient parser for the web app. It never rounds: too many decimals is an error.

## Identifiers (`src/identifiers.ts`)

The checks are syntactic only: SdI checks the tax registry (errors 00305 and 00306).

- **Partita IVA and 11-digit codice fiscale:** the check digit.
- **16-character codice fiscale:** the check character, with omocodia. The result decodes sex, birth date and the Belfiore code.
- **IBAN:** mod-97, plus the CIN for IT and SM IBANs.
- **CAP and province:** CAP and the province pattern are blocking. The province list is advisory.

`createSyntheticIdentifiers(seed)` generates deterministic, checksum-valid values for fixtures and developer sandboxes. Synthetic personal codes start with `XXX`, which no real surname produces. A synthetic Partita IVA can match a registered number, so synthetic identities stay in test mode.

## Civil dates (`src/civil-date.ts`)

Fiscal dates are `YYYY-MM-DD` in Europe/Rome. Use `todayInRome(now)`, never `new Date().toISOString().slice(0, 10)`: the UTC date is still "yesterday" between 00:00 and 01:00 Italian time (02:00 in summer). `addDays`, `addMonths` and `daysBetween` are calendar arithmetic that does not depend on the host time zone.

## Tests

Run `npm test -w @openfatture/domain`. The suite uses vitest, plus fast-check properties for money round-trips, canonicalisation idempotence, rounding symmetry, synthetic identifiers and the EU summer-time rule.
