# ADR-0030: Scoped API keys and bounded delegation

- **Status:** Accepted
- **Date:** 2026-12-16
- **Roadmap items:** [Sections 5.2 and 5.3, PR-29](../roadmap.md)
- **Related decisions:** [Storage](0006-single-table-key-design.md), [accounts](0017-account-layer-and-platform-model.md), [teams](0029-team-access.md)

## Context

A CRM needs to register clients. A checkout can prepare drafts, an invoicing service can assign numbers, and a dispatcher can submit approved invoices by ID. An IT team may automate access changes across apps without handling customer data. Reusing the owner's login for these tasks would couple their lifecycles and grant unnecessary authority.

## Decision

1. Operational credentials belong to a company or, for a platform, its account. Each has one environment and explicit scopes. Account keys can reach future companies too. Company administrators manage company credentials. Only account administrators manage account credentials. Scopes are immutable and writes imply reading the same resource. Issuance implies reading invoices. Dispatch alone can submit a finalized ID. A saved customer reference requires customer access. A restricted agent cannot issue, send or change company or account configuration.
2. Only a company owner can create, rotate or revoke a management credential. It has no data mode. The service checks a distinct action for listing members, inviting, changing membership, listing operational keys, issuing, rotating and revoking them. An explicit ceiling limits what it can delegate, including implied reads, permitted key modes and maximum child lifetime. A change to a person must fit before and after the edit. People join across both modes. Management keys cannot delegate administration, create another management credential or roll a sibling's secrets. A revoke-only service can shut down operational credentials across its company.
3. The server generates a random checksummed bearer secret with an `of_test_`, `of_live_` or `of_manage_` prefix. It returns it once over a non-cacheable response. Store SHA-256 digests and the last four characters. Never put secrets in events, audit records, error instances or idempotency records. A repeated issuance request with the same idempotency key fails closed for 72 hours. If the original response is lost, inspect the metadata and rotate. A supplied expiration must be in the future. Explicit `null` means no expiry.
4. Save metadata, lookup changes, the issuer check, optional retry marker, event and audit together in one transaction. Rolling replaces a secret under the same ID with up to 168 hours of overlap, capped at expiry. Only the most recent predecessor can overlap. Version checks protect against conflicting maintenance. Only unknown digests are cached, for 60 seconds. Successful use checks the record and any parent. Update last use at most once per minute.
5. The same transaction checks an acting management key's current policy, presented digest and validity. Pending invitations check the stable grant again at acceptance. Revocation or expiry disables dependent keys and pending grants. Accepted memberships are independent. Changing a human creator's role or removing them leaves organization keys intact. Review access history and credentials on departure.

## Consequences

The design costs additional strongly consistent reads for working credentials. It avoids keeping a cached authorization after revocation. Requests already authorized may be in flight. Changing access scope requires a replacement key and a deliberate cutover. No data migration, table scan or new secondary index is required. The initial release has no IP allowlist, fiscal approval queue or automatic owner email on staff departure. Live delivery remains disabled. The [English](../../apps/docs/src/content/docs/en/api/keys.md) and [Italian](../../apps/docs/src/content/docs/it/api/keys.md) guides include examples and operational recovery steps.

## Sintesi (IT)

Ogni integrazione riceve una chiave con permessi espliciti, ambiente e scadenza, anche senza limite di tempo. Solo il titolare può delegare la gestione degli accessi. Imposta i permessi massimi assegnabili e gli ambienti consentiti per le chiavi derivate. La revoca blocca le chiavi derivate e l’accettazione degli inviti ancora aperti. Chi ha già accettato mantiene il proprio accesso. Il segreto si vede una sola volta. Per sostituirlo è possibile mantenere valida la versione precedente fino a sette giorni.
