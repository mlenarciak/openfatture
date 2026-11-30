# ADR-0022: Licence split and when the repository goes public

- **Status:** Proposed: owner decision (before the repository goes public)
- **Date:** 2026-11-30
- **Decision:** D-22 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03
- **Roadmap items:** OPS-E; open questions Q-14, Q-19

## Context

The repository is private and has no licence file. Integrators should be able to embed the libraries in proprietary products; hosted forks of the server should share their changes. Contributor terms (DCO or CLA) are not chosen yet (Q-14).

## Proposal

1. **Apache-2.0** for the embeddable libraries: `domain`, `fatturapa`, `providers`, `storage`, `sdk`, `cli` and `mcp`.
2. **AGPL-3.0-or-later** for the server, web app, workers, SdI gateway and infrastructure.
3. **The repository goes public after M1 is deployed** and a security review of M1 passes.

## Consequences

- If accepted, integrators can embed the libraries in proprietary products, while hosted forks of the server must share their changes (AGPL network clause).
- The publication review must also remove AWS account IDs and ARNs from the operator records that still carry them ([ADR-0001](0001-aws-account-placement.md)).

### Until the owner decides

- No `LICENSE` files are added and no package `license` fields are changed.
- Nothing is published to npm ([ADR-0023](0023-npm-scope-and-publishing.md)).

### When the owner decides (OPS-E)

- Add the `LICENSE` files and the package `license` fields.
- Enable branch protection ([ADR-0011](0011-procedural-merge-gating.md)).
- Register the `of_` API-key prefix with GitHub's secret-scanning partner programme.
- Choose the contributor terms (Q-14).

## Sintesi (IT)

Proposta, in attesa della decisione del proprietario: licenza Apache-2.0 per le librerie riutilizzabili (`domain`, `fatturapa`, `providers`, `storage`, `sdk`, `cli`, `mcp`) e AGPL-3.0-or-later per server, app web, worker, gateway e infrastruttura. Il repository diventa pubblico dopo il rilascio di M1 e una revisione di sicurezza superata. Fino alla decisione non si aggiungono licenze e non si pubblica nulla.
