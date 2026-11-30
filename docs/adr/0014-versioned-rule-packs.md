# ADR-0014: Fiscal parameters live in versioned rule packs, never in handlers

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-14 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** FISC-06, FISC-10, ARCH-10
- **Roadmap items:** PR-09, PR-13, PR-39, OPS-A; risks R-05, R-06

## Context

Forfettario parameters changed at least six times in 18 months [R:forfettario intro]. From 2027-01-01 the TU IVA (D.Lgs. 10/2026) and the new TUIR (D.Lgs. 117/2026) change the legal references printed on invoices; from 2027-01-11 XSD 1.2.4 and the SdI rules 1.8.5 apply; the DDL Bilancio 2027 forfettario changes are pending legislation [P].

## Decision

1. Fiscal parameters are **typed code data in versioned rule packs** (`packages/domain/rules/IT/{2026,2027}.ts`). Each parameter has `value`, `effective_from`, `effective_to`, `source_url`, `confidence` (V/S/U/P) and `last_reviewed`.
2. Packs cover thresholds, rates and coefficient groups, INPS amounts, the bollo rules and calendar, the *diciture* by invoice date (with the U-01 option), the SdI rule set and XSD chosen by **expected reception date** (ARCH-10), per-adapter latency allowances (FISC-10) and the deadline calendar.
3. Handlers never hard-code a fiscal parameter. Every derived field records `{pointer, rule, source_url, confidence}` in `defaults_applied`.
4. Changes go through **rule-pack PRs, never hot-fixes**. The active version is reported as `rules_version` and listed by `GET /v1/meta/rules`.
5. Uncertain items ([U], roadmap [§3.9](../roadmap.md#39-fiscal-uncertainty-register-shipped-as-guarded-configurable-defaults)) ship as configurable defaults with a visible warning. Pending legislation ([P]) ships dormant: the engine supports separate 2027 thresholds, but only 2026 values are active until publication in the Gazzetta Ufficiale (OPS-A).

## Consequences

- The 2027 wording switch is a rule-pack change, announced by one dismissible banner per company, never a per-invoice badge (FISC-06).
- Every fiscal rule has a citation in code and a test (roadmap §8.0).

## Sintesi (IT)

I parametri fiscali (soglie, aliquote, coefficienti, bollo, diciture, scadenze, versione delle regole SdI) sono dati versionati nei *rule pack*, ciascuno con fonte, livello di certezza e date di validità. Non si scrivono mai nei gestori delle richieste. Le modifiche passano da PR dedicate; le voci incerte sono configurabili e segnalate, quelle in attesa di legge restano inattive.
