# ADR-0004: Recreate the Cognito pool in a new Identity stack

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-04 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ARCH-01, SEC-05, SEC-08
- **Roadmap items:** PR-02 (cycle test), PR-07, PR-15, PR-19, OPS-B; risk R-07

## Context

The live user pool, in the Data stack, has settings that are immutable or must be fixed before users exist: usernames are case-sensitive, `email` is not required and deletion protection is off. It has **0 users** [V: R:aws-live-state §6].

Plan v1 changed the pool where it stood and failed review (ARCH-01):

- a cross-stack cycle between the Data and App stacks;
- Cognito email through SES needs an identity that is already verified, so both cannot appear in one deploy;
- `ALLOW_REFRESH_TOKEN_AUTH` conflicts with refresh-token rotation, as `infra/src/application-stack.ts` already records.

## Decision

1. A new **Identity stack**, ordered **Data → Identity → App**.
2. **PR-07** deploys the SES domain identity first: Easy DKIM, MAIL FROM `mail.openfatture.com`, a dedicated configuration set, SPF and DMARC.
3. **PR-15** creates `UsersV2` only once SES reports `VerifiedForSendingStatus=true`; the deploy script checks this. The pool is case-insensitive, requires `email`, has deletion protection, an invite gate ([ADR-0019](0019-invite-only-sign-up.md)), email verification by code, a 12+ character password policy without composition rules, email OTP, the Essentials tier, managed login v2, a prefix domain that does not contain the account ID, and an `operators` group.
4. `WebClientV2` uses PKCE with refresh-token rotation and **without `ALLOW_REFRESH_TOKEN_AUTH`**; refresh goes through `/oauth2/token` ([ADR-0020](0020-session-token-handler.md)).
5. The WAF association and the JWT issuer live in App (App → Identity), so there is no cycle. A synth test fails on any cycle (PR-02).
6. The legacy pool stays in Data, retained, empty and still exported until OPS-B. Tenancy, segment and roles live in DynamoDB, **never in Cognito custom attributes**.

## Consequences

- Identity deploys need owner approval of the saved diff. With 0 users, rollback is trivial.
- `config.json`'s client ID changes when PR-19 switches the SPA.
- Threat protection (Plus tier) is not assumed. A custom `auth.openfatture.com` and passkeys wait for a us-east-1 certificate (v1.1).

## Sintesi (IT)

Il pool Cognito attuale ha impostazioni immutabili sbagliate e nessun utente. Si crea un nuovo pool `UsersV2` in un nuovo stack Identity (ordine Data → Identity → App): prima l'identità SES verificata (PR-07), poi il pool (PR-15), senza `ALLOW_REFRESH_TOKEN_AUTH`. Il vecchio pool resta, vuoto, fino a OPS-B. Ruoli e tenant restano in DynamoDB.
