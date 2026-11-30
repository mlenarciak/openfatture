# ADR-0021: Storage classes and retention: lock only live fiscal originals

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-21 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-10, SEC-11, FISC-05
- **Roadmap items:** PR-11, PR-21, PR-31, PR-36, PR-43, PR-45, PR-51

## Context

Plan v1 would have locked test, unsent and rejected documents and backups for 11 years under Object Lock, which would make erasure promises false (SEC-10). Uploads, downloads and idempotency blobs had no suitable home (SEC-11). The existing `Artifacts` bucket holds the SdI trust store.

## Decision

Four storage classes (roadmap [§4.9](../roadmap.md#49-rate-limiting-audit-storage-backups-observability)):

| Bucket | Contents | Protection and lifecycle |
| --- | --- | --- |
| `Workspace` (new) | Canonical renders, prepared files per attempt, all test-mode artifacts, imports, exports | KMS, unlocked; lifecycle per prefix (`test/` 90 days, `renders/` and `prepared/` 400 days, `imports/` 30 days, `downloads/` 7 days); uploads by presigned POST with `content-length-range` |
| `FiscalArchive` (new) | **Live fiscal originals and receipts, copied only at the terminal SdI outcome**; received invoices; NS records; the audit log | Object Lock enabled, **no default retention**; per-object governance retention: originals, receipts and audit 11 years, NS records 2 years |
| `Backups` (new) | Weekly DynamoDB exports | KMS, no lock, 90-day expiry |
| `ProviderInbox` (new, PR-51) | Raw Aruba callbacks | KMS, 90-day expiry |

`Artifacts` is untouched and never used for tenant data. Idempotency stores no response blobs at all (PR-36).

## Consequences

- Test, draft, pre-send, voided and unsent documents are never locked, so data deleted at closure disappears from backups within 90 days, as the privacy notice will state.
- Governance mode allows a documented, audited break-glass erasure where the law requires it.
- `FiscalArchive` is **not** "conservazione a norma"; users are pointed to the free AdE conservation service.
- All new buckets are retained Data-stack resources, deployed with owner approval.

## Sintesi (IT)

Quattro classi di archiviazione: `Workspace` (non bloccato, con scadenze per prefisso), `FiscalArchive` (Object Lock solo per gli originali fiscali live e le ricevute, copiati all'esito SdI definitivo, più l'audit), `Backups` (scadenza 90 giorni) e `ProviderInbox` (90 giorni). Documenti di test, bozze e documenti non inviati non vengono mai bloccati. `FiscalArchive` non è conservazione a norma.
