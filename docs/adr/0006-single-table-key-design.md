# ADR-0006: Single-table key design in the retained Ledger, derived from access patterns

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-06 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ARCH-02
- **Roadmap items:** PR-14, PR-18, PR-26, PR-28, PR-31; risk R-08

## Context

`Ledger` is a retained DynamoDB table with `pk`/`sk` string keys. Its key schema cannot change, a deploy can create at most one GSI, the next index must wait until the previous one is `ACTIVE`, and GSIs are eventually consistent. Today every company is one aggregate item with a 350 KB ceiling. Production holds 0 items, so this is the cheapest moment to fix the design (ARCH-02).

## Decision

1. Keep a **single-table design in the existing `Ledger`**, additive only.
2. Keys are derived from the **access-pattern table** (AP1–AP21 in roadmap [§4.5](../roadmap.md#45-dynamodb-key-design-arch-02)), which is the first artifact of this ADR.
3. **GSI1**, with an `INCLUDE` projection of the list-view attributes, serves per-company lists: `gsi1pk=CMP#<cmp>#<mode>#<TYPE>`.
4. A sparse **GSI2**, `KEYS_ONLY`, serves global work queues: `DUE#`, `OPEN#`, `UNDISP#`, `OPSQ#`.
5. Every item carries at most one `gsi1pk` and one `gsi2pk`. Both attribute names are reserved from PR-14, although GSI2 ships later.
6. **Uniqueness is enforced by guard items** written conditionally in the same transaction (`UNQ#`, `NUM#`, `VATCLAIM#`, `FNAME#`), **never by a GSI**.
7. Customer-VAT lookups are non-unique (`XCV#`): several customers can share a P.IVA, so the API warns (`duplicate_vat`) instead of refusing. Invoices by customer use materialised `XCI#` items.
8. Reads by ID are strongly consistent; lists from GSIs are documented as eventually consistent. TTL uses the attribute `ttl`; the stream view is `NEW_IMAGE` (PR-14).

## Consequences

- Each GSI PR deploys alone with owner approval (PR-18, then PR-26), and Data-stack deploys are serial (roadmap §8.0).
- Filters other than date use FilterExpressions at pilot scale; a dedicated status index is a post-v1 option.
- Transactions stay under 100 items; finalize touches 6–7.

## Sintesi (IT)

Si mantiene un'unica tabella DynamoDB (`Ledger`, già esistente e protetta), con modifiche solo additive. Le chiavi derivano da una tabella dei pattern di accesso. GSI1 serve gli elenchi per azienda, GSI2 (sparso) le code globali. L'unicità si garantisce con elementi di guardia nella stessa transazione, mai con un indice. Un indice per deploy.
