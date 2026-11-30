# ADR-0018: Proof of P.IVA control gates automated transmission, third-party email and inbound routing

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-18 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-01
- **Roadmap items:** PR-34, PR-50, PR-58; risk R-16; open questions Q-13, Q-20, Q-24

## Context

A P.IVA is public data, and SdI does not authenticate the cedente: the intermediary is the control (SEC-01). Without proof of control, anyone could sign up with a victim's P.IVA, obtain an Aruba binding, send realistic invoices by email in the victim's name, or receive the victim's inbound invoices (R-16, "cartiera" patterns).

## Decision

1. Every company carries `vat_verification`: `unverified`, `pending`, `verified` or `rejected`.
2. `verified` is required before:
   - any Aruba binding request reaches the operator;
   - `live_status=active` with a transmitting adapter (`aruba`);
   - automated live email to non-members;
   - the `VATCLAIM#` (uniqueness) and `ROUTE#` (inbound routing) pointers are created.
3. Accepted methods, in order of preference (roadmap [§4.8](../roadmap.md#48-sandbox-vs-live-vat-ownership-verification-and-live-activation-decisions-d-05-d-18)):
   - `aruba_delegation`: an accepted Route B delega from the company's own Aruba account;
   - `pec_challenge`: an OTP to a PEC address the operator confirms in INI-PEC or a visura camerale. Not offered to those without a registered PEC, such as many Gestione Separata freelancers;
   - `operator_kyc` (pilot default for forfettari): a recorded checklist and a short video call. **No document copies are stored**, only the checklist, the document type and the last 4 characters of its number, the operator and the time;
   - SPID/CIE through an OIDC aggregator is v1.1 (Q-20).
4. P.IVA uniqueness applies to **verified companies only**, so an unverified sign-up cannot squat a P.IVA.
5. The `manual` route needs no verification: the user uploads under their own SPID/CIE, so OpenFatture transmits nothing in their name.

## Consequences

- The operator uses only the verified contact for any Aruba step ([ADR-0003](0003-aruba-binding-routes.md)).
- A last-line invariant in the worker asserts that the cedente in the final bytes equals the verified identity (SEC-03).
- The adequacy of `operator_kyc` for the operator's liability is a legal question (Q-13).

## Sintesi (IT)

Una P.IVA è pubblica e lo SdI non autentica il cedente. Per questo l'invio automatico tramite Aruba, le email automatiche a terzi e l'instradamento delle fatture ricevute richiedono una verifica del controllo della P.IVA: delega Aruba, OTP su PEC confermata in INI-PEC, oppure, nel pilot, una verifica dell'operatore senza conservare copie dei documenti. Il percorso manuale non la richiede.
