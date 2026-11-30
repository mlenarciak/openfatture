# ADR-0026: Self-host v1 is one Docker image with OIDC and the sandbox, manual and PEC adapters

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-26 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ARCH-06, UX-06
- **Roadmap items:** PR-14 (KV port), PR-52, PR-56, PR-61; risk R-18

## Context

Plan v1 offered several self-host flavours (a single-company CDK deployment and Docker) and a home-made password system. Own-credentials Aruba and a direct SdI channel need contracts or accreditation per installation. Forfettari need an automatic route that costs nothing (ARCH-06, UX-06).

## Decision

1. **Docker only:** one image with the API, the web app and the docs. The single-company CDK path is marked unsupported.
2. **Authentication:** OIDC with any compliant provider, plus a **bootstrap token** printed once at first start that unlocks `/setup` to bind the first OIDC subject as owner. **No home-made password system.** API keys work as in hosted.
3. **Adapters:** `sandbox`, `manual` and **`pec`** (SMTP to SdI, IMAP for receipts and inbound invoices), PEC being the recommended route for forfettari. Own-credentials Aruba and `sdi-direct` are v1.1 ([ADR-0016](0016-v1-1-deferrals.md)).
4. **Storage:** an SQLite implementation of the same key-value port as hosted, verified by one shared contract suite (`packages/storage`).

## Consequences

- PEC providers differ in SMTP and IMAP behaviour, so settings are configurable, CI runs a simulator and the docs cover two providers (R-18).
- The self-hosting guide documents every AdE step with exact labels (PR-61).

## Sintesi (IT)

L'installazione in proprio della v1 è un'unica immagine Docker con API, app web e documentazione. L'accesso usa OIDC più un token di avvio mostrato una sola volta, senza un sistema di password fatto in casa. Gli adattatori sono `sandbox`, `manual` e `pec` (consigliato per i forfettari); l'archiviazione usa SQLite con la stessa interfaccia chiave-valore del servizio ospitato.
