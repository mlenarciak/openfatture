# ADR-0011: Protecting the main branch and reviewing changes

- **Status:** Accepted
- **Date:** 2026-11-30, updated 2026-12-30
- **Decision:** D-11 in [the roadmap](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03, ROAD-04
- **Roadmap items:** OPS-E

## Context

The private repository originally used procedural checks. [Publication](0022-licence-and-publication.md) enables GitHub to enforce the merge checks on the current plan.

## Decision

Protect `main` for all writers, including administrators. Require a pull request, resolved conversations, an up-to-date branch and the following GitHub Actions checks.

- `check` runs the application, infrastructure, browser and integration suites.
- `OpenAPI contract (diff, Spectral, oasdiff)` checks the API contract, generated clients and published legal versions.
- `No AWS account IDs or ARNs in the roadmap and ADRs (blocking)` checks planning documents.

Force pushes and branch deletion are disabled. The Markdown link report remains advisory. With one maintainer, the rule does not require approval from a second writer. Revisit the approval count when another maintainer can review pull requests.

## Consequences

Review usability, API design, data handling and deploy impact before merging. Record evidence with each PR. Keep deployment authorization and the [production review boundary](../deployment.md#deploy-boundary) separate from merging. Agents need explicit authorization for merges and deployments.

## Sintesi (IT)

La protezione di `main` si applica anche agli amministratori. Ogni modifica passa da una pull request aggiornata, con le discussioni risolte e i tre controlli obbligatori superati. Sono vietati il push forzato e la cancellazione del ramo. Con un solo manutentore non è richiesta una seconda approvazione.
