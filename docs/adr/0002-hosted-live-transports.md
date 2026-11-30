# ADR-0002: Hosted live transports: manual upload by default, Aruba on request

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-02 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** UX-05, FISC-05
- **Roadmap items:** PR-27, PR-43, PR-44, PR-50, PR-51, PR-55, PR-58; risks R-17, R-21; open question Q-1

## Context

Hosted tenants need a live transmission route. The operator's accredited SdI channel cannot serve them: SdI allows one web-service channel per P.IVA, and that channel belongs to the operator's own company [R:ade-setup §10.6.10].

Aruba, through the operator's reseller Premium account, is the hosted provider named by the mission. Every Aruba binding needs a human step at the operator and answers from Aruba on the commercial model (Q-1).

The Agenzia delle Entrate portal "Fatture e Corrispettivi" (F&C) lets every taxpayer upload an invoice file with their own SPID or CIE, so a guided manual upload needs no human at the operator.

## Decision

Two hosted live adapters (roadmap [§4.2.2](../roadmap.md#422-adapters-in-v1)):

| Adapter | Role | Precondition |
| --- | --- | --- |
| `manual` | **Default, available immediately.** OpenFatture prepares the correctly named XML; the user uploads it in F&C ("Trasmissione → Invia il file"), calls `mark_sent` and imports the SdI receipt, which is matched by its `Hash` | None beyond live activation: the upload happens under the user's own identity |
| `aruba` | "Invio automatico tramite Aruba", **on request** | `vat_verification=verified` ([ADR-0018](0018-vat-ownership-verification.md)) and an `active` binding ([ADR-0003](0003-aruba-binding-routes.md)) |

The operator's SdI channel stays a **TEST** reference.

## Consequences

- The first live invoice needs no operator involvement and no Aruba contract answers.
- The Aruba investment is bounded (PR-27, PR-44, PR-51, PR-58), DEMO-first and off by default; the first enablement of `arubaEnabled` needs owner approval.
- Manual-route users must import their receipts, or the status stays `submitted`. Reminders after 2 and 5 days and a dashboard count mitigate this (R-21).
- The fiscal original is unambiguous on both routes: Aruba's signed file with `includeFile`, or the prepared bytes whose SHA-256 matches the receipt's `Hash` (FISC-05).

## Sintesi (IT)

Per i clienti ospitati l'invio reale avviene in due modi: `manual` (predefinito e subito disponibile: OpenFatture prepara l'XML, l'utente lo carica su Fatture e Corrispettivi con il proprio SPID/CIE e importa la ricevuta) e `aruba` (invio automatico su richiesta, solo dopo la verifica della P.IVA e con un collegamento attivo). Il canale SdI accreditato dell'operatore resta in TEST.
