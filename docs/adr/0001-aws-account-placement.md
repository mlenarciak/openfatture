# ADR-0001: Stay in the current AWS account for the build and the invite-only pilot

- **Status:** Accepted (interim). The final account placement is an owner decision, due before the sign-up gate opens.
- **Date:** 2026-11-30
- **Decision:** D-01 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ROAD-01
- **Roadmap items:** PR-02 (context profile), PR-15 (Identity v2), OPS-F (opening the sign-up gate); risk R-11; open question Q-16

## Context

Production runs in the AWS account that is also the AWS Organizations management account, shared with other workloads of the operator [R:aws-live-state R8]. Service control policies do not apply to a management account, the 400-execution Lambda concurrency limit is shared, and the blast radius of a mistake is large.

Production is empty today: 0 Cognito users and 0 DynamoDB items. Moving now costs little. Creating accounts and changing the organisation are outside agent authority.

## Decision

1. Build and run the **invite-only pilot** in the current account.
2. The owner decides on a **dedicated member account before the sign-up gate opens** (OPS-F). The gate cannot open without this decision (ADR-0019).
3. Everything stays **account-portable**: a non-secret context profile (`infra/deploy/prod.context.json`, PR-02), and no hard-coded account IDs or ARNs in source code or in the published planning docs (the roadmap and the ADRs, enforced by `npm run docs:check`). The existing operator records (`docs/deployment.md`, `docs/aws-review.md`, `infra/README.md`, `infra/SDI-TEST-GATEWAY.md`) and the CDK context cache `infra/cdk.context.json` still name the account; they are cleaned in the review before the repository goes public ([ADR-0022](0022-licence-and-publication.md)).
4. If production moves later, users move with a **Cognito user-migration trigger** in the new account, which authenticates against the old pool on first sign-in. With an invite-only pool this touches a handful of users (roadmap [§4.7](../roadmap.md#47-identity-cognito-v2-and-the-session-token-handler-decisions-d-04-d-19-d-20)).

## Consequences

- M0 and M1 do not wait for an owner action.
- During the pilot the shared blast radius remains. It is reduced by least-privilege roles, reserved concurrency on every OpenFatture function (Σ ≤ 150 of 400) and the audit trail in `FiscalArchive` (R-11).
- CloudTrail, GuardDuty and AWS Config remain account-level decisions outside the Openfatture stacks.

## Sintesi (IT)

Per lo sviluppo e per la fase pilota su invito si resta nell'account AWS attuale, che è anche l'account di gestione dell'organizzazione. Prima di aprire le registrazioni il proprietario decide se spostare la produzione in un account membro dedicato. Il progetto resta portabile (profilo di contesto, nessun ID di account né ARN nel codice, nella roadmap e negli ADR; i registri operativi esistenti si ripuliscono prima della pubblicazione del repository); in caso di spostamento gli utenti migrano con un trigger Cognito di *user migration*.
