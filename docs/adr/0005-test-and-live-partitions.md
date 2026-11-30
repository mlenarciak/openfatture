# ADR-0005: Test and live partitions per company, with a sealed test mode

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-05 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-02, API-07
- **Roadmap items:** PR-13, PR-22, PR-25, PR-38, PR-50

## Context

A free test mode that behaves like production is the core of the developer experience. If test mode can touch the real world, it becomes a phishing vector (realistic invoice emails to anyone) or a way to change live fiscal settings with a test key (SEC-02).

## Decision

Stripe-style partitions (roadmap [§4.8](../roadmap.md#48-sandbox-vs-live-vat-ownership-verification-and-live-activation-decisions-d-05-d-18)):

1. Every company has a `test` and a `live` data partition (`CMP#<cmp>#<mode>`). A key's mode comes from its prefix (`of_test_`, `of_live_`); a key that also sends a different `OpenFatture-Mode` gets `400 mode_mismatch`. A dashboard session sends `OpenFatture-Mode: test|live` on every company-scoped call. There is no default, and never an implicit live: a missing header gets `400 mode_required`. Objects never cross modes.
2. **Test is sealed from the real world:**
   - email goes only to verified members of the company; everything else is captured in "Posta di test";
   - test PDFs carry the watermark "TEST – documento non valido ai fini fiscali", and test XML carries a first `Causale` "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI";
   - webhooks are HTTPS-only with the same SSRF guard as live.
3. **The fiscal profile is partitioned per mode.** `PROFILE#live` is authoritative; `PROFILE#test` is a copy reset with `reset_from_live`. Live-profile writes require live credentials.
4. **Live is gated by explicit activation.** Until `POST /v1/live_activation` succeeds, `finalize` and `send` return `403 live_mode_not_activated`. OpenFatture makes no fiscal transmission before that point.
5. Developer sandboxes (`sandbox_only=true`) have no live partition. In live, sandbox magic values have no special meaning and are not rejected (API-07).

## Consequences

- Every API, storage and email path takes the mode from the authenticated context (§5.1), never from the payload.
- Live automated email is allowed only for verified companies, with a fixed subject and per-company rate limits (PR-38).

## Sintesi (IT)

Ogni azienda ha due partizioni separate, test e live, come in Stripe. Una sessione indica sempre la modalità con `OpenFatture-Mode`, senza valore predefinito (`400 mode_required`). La modalità test è isolata dal mondo reale: email solo ai membri verificati, PDF e XML con filigrana di prova, profilo fiscale separato. La modalità live richiede un'attivazione esplicita; prima di essa OpenFatture non trasmette nulla.
