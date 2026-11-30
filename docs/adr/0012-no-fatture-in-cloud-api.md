# ADR-0012: No Fatture in Cloud API usage; file-based migration only

- **Status:** Accepted. Legal confirmation of file-based import is open question Q-11.
- **Date:** 2026-11-30
- **Decision:** D-12 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** none (recorded from the research phase)
- **Roadmap items:** PR-10 (proxy removal), PR-42 (imports), PR-60 (migration guide)

## Context

The Fatture in Cloud API Acceptable Use Policy §6 forbids using TeamSystem APIs to build a competing product [R:fattureincloud-api §13]. The repository's existing Fatture in Cloud proxy route also exposed per-company `access_token`s to the browser [R:fattureincloud-api §13.2].

## Decision

1. OpenFatture **never calls the Fatture in Cloud API**.
2. Migration from Fatture in Cloud is **file-based only**: its ZIP export, SdI XML and p7m files, AdE bulk downloads and CSV.
3. The Fatture in Cloud proxy route is **removed in PR-10**.
4. There is no importer built on the Fatture in Cloud API and no Fatture-in-Cloud-compatible API shim (roadmap §1.4, non-goal 12).

## Consequences

- Users migrate by exporting files and switching their recipient code; the migration guide (PR-60) explains both.
- The token-leak path disappears with the route.

## Sintesi (IT)

OpenFatture non usa mai le API di Fatture in Cloud, perché la loro policy d'uso vieta di costruire un prodotto concorrente. La migrazione avviene solo tramite file (export ZIP, XML/p7m, download AdE, CSV). La rotta proxy esistente viene rimossa in PR-10.
