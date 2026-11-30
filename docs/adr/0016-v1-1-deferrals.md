# ADR-0016: Defer PA sending, remote MCP, hosted PEC, own-Aruba, sdi-direct, TD16 and RF02 to v1.1

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-16 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** UX-03, UX-04, UX-06
- **Roadmap items:** roadmap [§1.4](../roadmap.md#14-non-goals-for-this-iteration-v1) (non-goals) and [§8.3](../roadmap.md#83-post-v1-operational-and-backlog-items-not-counted-in-the-61) (v1.1 candidates)

## Context

The plan's rule is that fiscal correctness wins over breadth, and fiscal rules are never guessed. Several features were not researched deeply enough, need a security review, or depend on unverified authentication.

## Decision

These are **v1.1**, not v1:

| Feature | Why it waits |
| --- | --- |
| Sending to the public administration (FPA12) | CIG/CUP rules, split-payment scope and refusal reasons were not researched. The model keeps the FPA12 fields; sending sits behind a disabled flag |
| A remote MCP server with OAuth | Cognito lacks dynamic client registration; the auth story is unverified. v1 ships a local stdio MCP with API keys |
| PEC as a hosted transport | Storing a user's PEC mailbox password, a mailbox with legal value, in a multi-tenant service needs its own security review |
| Own-credentials Aruba and `sdi-direct` for self-hosters | Accreditation and contracts per installation; self-host v1 ships `pec` instead ([ADR-0026](0026-self-host-v1.md)) |
| TD16 (and TD02/TD06) | TD16 moves with its N6.x trigger (UX-04) |
| Issuing under RF02 (minimi) | The regime's wording and rules were not researched. The fork recognises RF02, explains why and offers a waitlist (UX-03) |

## Consequences

- Each item has a placeholder in the model or the UI, so v1.1 adds behaviour without breaking contracts.
- The full list of v1.1 candidates is kept in roadmap §8.3.

## Sintesi (IT)

Rimandati alla v1.1: invio alla Pubblica Amministrazione, server MCP remoto, PEC come trasporto ospitato, Aruba con credenziali proprie e canale SdI diretto per chi installa in proprio, TD16 e l'emissione in regime dei minimi (RF02). Il motivo è sempre lo stesso: ricerca insufficiente, revisione di sicurezza necessaria o autenticazione non verificata.
