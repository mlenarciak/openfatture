# ADR-0010: Docs at openfatture.com/docs with a hash-based CSP; API on a regional REST API

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-10 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ARCH-07, SEC-05
- **Roadmap items:** PR-10, PR-12, PR-19

## Context

- The CloudFront certificate is in us-east-1 and covers only the apex `openfatture.com`. There is no CDK bootstrap in us-east-1, so a new subdomain behind CloudFront, or a CLOUDFRONT-scope WAF ACL, is not available without one.
- AWS WAF cannot be attached to an API Gateway HTTP API; it can be attached to a REST API stage and to a Cognito user pool (SEC-05).
- The docs generator (Astro Starlight) emits inline scripts, and the app's CSP forbids `unsafe-inline` (ARCH-07).

## Decision

1. **Docs** are served at `https://openfatture.com/docs/` from the existing distribution, in **their own CloudFront behaviour** with their own response-headers policy. A post-build script computes the SHA-256 hash of every inline script, and the CSP allows scripts **by hash only**. No third-party scripts; search is self-hosted; the API reference has "try it" disabled.
2. **API** is served at `https://api.openfatture.com/v1` by a **regional REST API** with an ACM certificate in eu-south-1 created in-stack and a **regional WAF ACL** that is also associated with the Cognito pool.
3. Fallbacks that need a us-east-1 certificate (a `docs.` subdomain, a custom auth domain) are v1.1 and an owner decision.

## Consequences

- An e2e check fails on any CSP violation in docs search or the API reference, and a test keeps the CSP under CloudFront's header-length limit.
- The Route 53 alias for `api.openfatture.com` needs owner approval (PR-10).
- The token handler's residual same-origin risk from `/docs` is bounded by hash-only scripts and no user content ([ADR-0020](0020-session-token-handler.md)).

## Sintesi (IT)

La documentazione è pubblicata su `openfatture.com/docs` con un proprio comportamento CloudFront e una CSP basata sugli hash degli script inline. L'API pubblica è su `api.openfatture.com`, servita da una REST API regionale con WAF regionale condiviso con il pool Cognito. Non serve alcun bootstrap in us-east-1.
