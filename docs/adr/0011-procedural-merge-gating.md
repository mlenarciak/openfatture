# ADR-0011: Procedural merge gating while the repository is private

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-11 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-03, ROAD-04
- **Roadmap items:** roadmap [§8.0](../roadmap.md#80-process-rules-apply-to-every-pr), OPS-E

## Context

The repository is private on a GitHub plan that offers no branch protection for private repositories [R:repo-map §1]. Branch protection is free for public repositories.

## Decision

1. While the repository is private, merge gating is **procedural and mandatory**. Before a merge:
   - CI is green: `npm run check`, the Docker build, `npm run sdi:check`, `npm run test:integration`, `npm run infra:synth` (with the cross-stack cycle test once PR-02 lands) and the e2e suite, plus each gate as it arrives (OpenAPI diff, Spectral, oasdiff, docs parity, XSD golden fixtures, CSP check);
   - an adversarial review (usability, API design, security) is completed and addressed;
   - the PR description follows the template in §8.0, including the deploy impact.
2. **Branch protection is enabled on the day the repository goes public** (OPS-E, [ADR-0022](0022-licence-and-publication.md)).
3. Agents never merge or deploy unless their task explicitly authorises it, and they stay within the deploy boundary of §8.0.

## Consequences

- The gates rely on discipline until branch protection exists. Each PR records its test evidence and review outcome so a reviewer can check them.

## Sintesi (IT)

Finché il repository è privato, il controllo prima del merge è procedurale ma obbligatorio: CI verde, revisione avversariale completata e risolta, descrizione della PR secondo il modello. La protezione dei branch si attiva il giorno in cui il repository diventa pubblico.
