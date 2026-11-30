# ADR-0003: Support both Aruba binding routes (A: managed cedente, B: delega)

- **Status:** Accepted. The default route for third-party companies is pending legal review (Q-9) and Aruba's answers (Q-1, Q-8).
- **Date:** 2026-11-30
- **Decision:** D-03 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-01, SEC-07, UX-05, UX-08
- **Roadmap items:** PR-27, PR-34, PR-44, PR-58; open questions Q-1, Q-6, Q-8, Q-9

## Context

A company can be bound to the operator's Aruba Premium account in two ways [R:aruba-api §14]:

- **Route A, `managed-sub-account`:** a "cedente aggiuntivo" inside the Premium (public list price €15 + IVA per year). The Premium holder owns the data, and removing the cedente erases its Aruba data within 7 days [V]. There is no provisioning API: the operator adds the cedente in the Aruba panel with an OTP.
- **Route B, `delegated-account`:** the company's own Aruba Base account delegates to the Premium. The company owns its data, but setup has more friction (a Base account, a 9-step setup with SMS OTP, the delega).

SdI does not authenticate the cedente, so the binding is where control of the P.IVA must be proven (SEC-01).

## Decision

1. Support **both** routes. Both require `vat_verification=verified` ([ADR-0018](0018-vat-ownership-verification.md)) and the mandate accepted by the company's representative. On Route B the accepted delega is itself the proof (`aruba_delegation`).
2. The operator contacts the cedente **only through the verified contact** from the verification record, never a free-text email.
3. Bindings are modelled as human actions `{actor, place, requiresOtp, detector, state}`, shown as a progress tracker and listed in the operator console. Detection uses **read calls only**; no probe upload is ever sent to production Aruba.
4. The recipient code `KRRH6B9` is offered for registration in F&C **only after the binding is `active`** (U-17, Q-6).
5. Route A removal is guarded: blocked until the user attests the AdE change, or 30 days pass after two reminders (UX-08).

## Consequences

- The pilot turnaround is stated in the UI ("di solito entro 2 giorni lavorativi"), measured, and alarmed after 3 business days.
- Premium expiry raises operator alarms at 90, 60 and 30 days and tenant notices at 60 and 30 days.
- The default route offered to third parties stays undecided until the legal review of Route A data ownership (Q-9).

## Sintesi (IT)

Si supportano entrambe le modalità di collegamento ad Aruba: Route A (cedente aggiuntivo nel Premium dell'operatore, dati in capo al titolare del Premium) e Route B (delega dall'account Aruba Base dell'azienda, dati in capo all'azienda). Entrambe richiedono la verifica della P.IVA; la delega della Route B vale già come prova. La modalità predefinita per aziende terze attende la revisione legale.
