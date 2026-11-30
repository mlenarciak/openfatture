# ADR-0023: The @openfatture npm scope, owner-only publishing with provenance

- **Status:** Proposed: owner decision
- **Date:** 2026-11-30
- **Decision:** D-23 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03, SEC-12
- **Roadmap items:** PR-46 (SDK and CLI packages); open question Q-19

## Context

The workspace packages are already named `@openfatture/*`. Publishing them is a supply-chain act: whoever controls the npm organisation controls what integrators install (SEC-12).

## Proposal

1. The **npm scope is `@openfatture`**. The owner registers the npm organisation.
2. **Only the owner publishes**, from CI, with **npm provenance**.
3. **Nothing is published before the licence decision** ([ADR-0022](0022-licence-and-publication.md)).

## Consequences

- PR-46 builds and tests the SDK and CLI packages but does not publish them.
- Agents never hold npm publishing credentials.

## Sintesi (IT)

Proposta, in attesa della decisione del proprietario: lo scope npm è `@openfatture`, l'organizzazione npm è registrata dal proprietario e solo il proprietario pubblica, dalla CI e con *provenance*. Nulla viene pubblicato prima della decisione sulla licenza.
