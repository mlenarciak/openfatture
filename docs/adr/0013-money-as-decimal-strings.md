# ADR-0013: Money as decimal strings in the API, BigInt micro-units inside

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-13 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** API-05, API-04
- **Roadmap items:** PR-03, PR-09, PR-13, PR-36

## Context

Floating-point amounts drift, and SdI checks totals (00421, 00422, 00423) against its own algorithms [R:fatturapa-sdi-rules §6]. Idempotency fingerprints need one canonical body per request, and each field needs exactly one schema (API-05).

## Decision

1. Amounts, unit prices, quantities and percentages are **decimal strings only** in the API. JSON numbers are rejected with `422 invalid_decimal`. One pattern per kind, for example amounts `^-?\d{1,11}\.\d{2}$` and unit prices with up to 8 decimals; quantities are never negative.
2. Internally, values are **BigInt micro-units** (1e-8 for prices and quantities, 1e-2 for amounts) and are emitted with 2 decimals.
3. Values are **canonicalised before fingerprinting**, so idempotency fingerprints are stable (API-04).
4. **Negative unit prices are allowed** (advance deductions, discount lines), rounded **half away from zero**; positive values round half-up. A TD01 or TD24 total must be greater than 0 (`422 total_not_positive`, which suggests a credit note).
5. XML is generated with **zero tolerance**. The validator mirrors SdI's own tolerances (±0.01 on line totals and on tax, 00423 and 00421; ±1.00 on each rate group's taxable amount, 00422), so it judges any file the way SdI does.

## Consequences

- A property-based suite checks that render → parse → re-validate passes 00421/00422/00423 for random inputs, including negative lines.
- SDKs ship decimal helpers; clients cannot send floats by accident.

## Sintesi (IT)

Nell'API gli importi sono solo stringhe decimali (i numeri JSON sono rifiutati); internamente si usano interi BigInt in micro-unità. I valori sono canonicalizzati prima dell'impronta di idempotenza, i prezzi negativi sono ammessi con arrotondamento lontano dallo zero, e l'XML è generato con tolleranza zero rispetto agli algoritmi SdI.
