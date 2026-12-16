# Architecture decision records

> **Italiano:** questo registro raccoglie le decisioni della [roadmap](../roadmap.md) (sintesi in [italiano](../roadmap.it.md)). Ogni ADR contiene una sezione "Sintesi (IT)". Lo stato "Proposed: owner decision" significa *proposta in attesa della decisione del proprietario*: nulla di irreversibile si fa sulla sua base.

Each record captures one decision of the [roadmap](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01): ADR-00NN records decision D-NN. Every record states its context, the decision, its consequences, the review findings it answers and the roadmap PRs that implement it.

**Status values**

| Status | Meaning |
| --- | --- |
| Accepted | In force. Later PRs implement it |
| Accepted, with a named pending input | In force; one part waits for an owner, legal or Aruba answer, which the record names |
| Proposed: owner decision | A proposal for the owner. Not in force, and nothing irreversible (publishing, licensing, pricing) is done on its basis until the owner decides |
| Superseded by ADR-NNNN | Replaced; kept for history |

## Index

| ADR | Decision | Status |
| --- | --- | --- |
| [ADR-0001](0001-aws-account-placement.md) | Stay in the current AWS account for the build and the invite-only pilot | Accepted (interim); account placement is an owner decision before the gate opens |
| [ADR-0002](0002-hosted-live-transports.md) | Hosted live transports: manual upload by default, Aruba on request | Accepted |
| [ADR-0003](0003-aruba-binding-routes.md) | Support both Aruba binding routes (A: managed cedente, B: delega) | Accepted; third-party default pending legal review |
| [ADR-0004](0004-identity-stack-and-cognito-pool-v2.md) | Recreate the Cognito pool in a new Identity stack | Accepted |
| [ADR-0005](0005-test-and-live-partitions.md) | Test and live partitions per company, with a sealed test mode | Accepted |
| [ADR-0006](0006-single-table-key-design.md) | Single-table key design in the retained Ledger, derived from access patterns | Accepted |
| [ADR-0007](0007-aruba-rate-budget-and-tenant-ceiling.md) | No NAT gateway; a global Aruba rate budget, a send queue and a stated tenant ceiling | Accepted |
| [ADR-0008](0008-aruba-callbacks-rest-api-to-s3.md) | Aruba callbacks through a REST API that writes directly to S3 | Accepted |
| [ADR-0009](0009-sdi-test-stack-and-desired-count.md) | Keep the SdI TEST stack and control its desired count | Accepted; teardown is an owner decision |
| [ADR-0010](0010-docs-path-and-regional-rest-api.md) | Docs at openfatture.com/docs with a hash-based CSP; API on a regional REST API | Accepted |
| [ADR-0011](0011-procedural-merge-gating.md) | Procedural merge gating while the repository is private | Accepted |
| [ADR-0012](0012-no-fatture-in-cloud-api.md) | No Fatture in Cloud API usage; file-based migration only | Accepted |
| [ADR-0013](0013-money-as-decimal-strings.md) | Money as decimal strings in the API, BigInt micro-units inside | Accepted |
| [ADR-0014](0014-versioned-rule-packs.md) | Fiscal parameters live in versioned rule packs, never in handlers | Accepted |
| [ADR-0015](0015-four-card-onboarding-fork.md) | A four-card onboarding fork with one API contract | Accepted |
| [ADR-0016](0016-v1-1-deferrals.md) | Defer PA sending, remote MCP, hosted PEC, own-Aruba, sdi-direct, TD16 and RF02 to v1.1 | Accepted |
| [ADR-0017](0017-account-layer-and-platform-model.md) | An account layer above companies, account keys and hosted activation links | Accepted |
| [ADR-0018](0018-vat-ownership-verification.md) | Proof of P.IVA control gates automated transmission, third-party email and inbound routing | Accepted |
| [ADR-0019](0019-invite-only-sign-up.md) | Sign-up stays invite-only until onboarding, legal pages and the account decision exist | Accepted |
| [ADR-0020](0020-session-token-handler.md) | A session token handler with an encrypted HttpOnly refresh cookie | Accepted |
| [ADR-0021](0021-storage-classes-and-retention.md) | Storage classes and retention: lock only live fiscal originals | Accepted |
| [ADR-0022](0022-licence-and-publication.md) | Licence split and when the repository goes public | **Proposed: owner decision** |
| [ADR-0023](0023-npm-scope-and-publishing.md) | The @openfatture npm scope, owner-only publishing with provenance | **Proposed: owner decision** |
| [ADR-0024](0024-cli-binary-name.md) | The CLI binary is `ofa` (working name) | **Proposed: owner decision** |
| [ADR-0025](0025-pilot-pricing.md) | Free during the pilot; the operator bears the Aruba per-cedente cost | **Proposed: owner decision** |
| [ADR-0026](0026-self-host-v1.md) | Self-host v1 is one Docker image with OIDC and the sandbox, manual and PEC adapters | Accepted |
| [ADR-0027](0027-datakey-log-group-name-pattern.md) | Narrow the DataKey log-group condition by name pattern | Accepted |
| [ADR-0028](0028-events-outbox-stream-router-and-audit-archive.md) | Events and jobs: a transactional outbox, a filtered stream router, a reconciliation sweep and a daily audit archive | Accepted |
| [ADR-0029](0029-team-access.md) | Company teams, verified invitations and employee permissions | Accepted |
| [ADR-0030](0030-delegated-api-keys.md) | Scoped API keys and bounded delegation | Accepted |

## Adding or changing a decision

1. Take the next free number and name the file `NNNN-kebab-case-title.md`.
2. Start with `# ADR-NNNN: Title`, then the metadata list with a `- **Status:**` line, then the sections Context, Decision (or Proposal), Consequences and Sintesi (IT).
3. Never rewrite the decision of an accepted ADR. Write a new ADR and mark the old one "Superseded by ADR-NNNN".
4. Add the record to the index above and, when it changes the plan, update [the roadmap](../roadmap.md) in the same PR.
5. Run `npm run docs:check`. It verifies the numbering, the title and status lines, this index and every relative link.
