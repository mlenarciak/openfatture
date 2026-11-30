# ADR-0021: Storage classes and retention: lock only live fiscal originals

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-21 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-10, SEC-11, FISC-05
- **Roadmap items:** PR-11, PR-21, PR-31, PR-36, PR-43, PR-45, PR-51
- **Implemented:** the three Data-stack buckets in PR-11 (see [Implementation](#implementation-pr-11)); the writers arrive with PR-21, PR-31, PR-42, PR-43 and PR-45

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

### Implementation (PR-11)

`infra/src/data-stack.ts` creates `Workspace`, `FiscalArchive` and `Backups` in `Openfatture-<stage>-Data`. Each one is retained (`DeletionPolicy` and `UpdateReplacePolicy` `Retain`), keeps a CloudFormation-generated name, blocks all public access, enforces bucket-owner object ownership (no ACLs), denies every request without TLS, uses SSE-KMS with the `DataKey` and an S3 bucket key, and sends no S3 notifications. Their logical IDs are pinned in `infra/src/protected.ts`, so the preflight blocks a replacement or a deletion.

| Bucket | Versioning | Object Lock | Lifecycle rules (rule ID: action) | Bucket policy beyond TLS-only |
| --- | --- | --- | --- | --- |
| `Workspace` | off | none | `expire-test`: `test/` after 90 days; `expire-renders`: `renders/` after 400 days; `expire-prepared`: `prepared/` after 400 days; `expire-imports`: `imports/` after 30 days; `expire-downloads`: `downloads/` after 7 days; `abort-incomplete-uploads`: incomplete multipart uploads after 1 day. `kyc/` has no rule: it is reserved and never holds documents | none. CORS allows only `POST` (presigned POST uploads) from `https://<domainName>`, which is `https://openfatture.com` in the production profile; without a custom domain there is no CORS rule |
| `FiscalArchive` | on (Object Lock requires it) | enabled at creation, **no default retention** (no `ObjectLockConfiguration` rule) | none | denies `s3:BypassGovernanceRetention` to every principal except the break-glass role; denies `s3:PutObject` and `s3:PutObjectRetention` in `COMPLIANCE` mode |
| `Backups` | on | none | `expire-exports`: current versions after 90 days, noncurrent versions 1 day after they become noncurrent, incomplete multipart uploads after 1 day; `remove-expired-delete-markers` | none |

- **Retention is set per object, never by default.** The writers (PR-21 audit, PR-42 received invoices, PR-43 fiscal originals and NS records) set `GOVERNANCE` mode with a retain-until date on PUT. Compliance mode is denied by the bucket policy: nobody, not even the root user, can shorten or lift it, so it would make a lawful erasure impossible.
- **Break-glass role.** `openfatture-<stage>-fiscal-archive-break-glass` is the only principal the bucket policy lets bypass governance retention. Its trust policy names only the stack's own account (delegation to IAM in that account), and no user, group or role is granted `sts:AssumeRole` on it: an infra test checks every stack for such a grant. Its permissions allow erasure only: listing versions, reading and shortening retention, the bypass, and deleting objects and versions. It cannot read object content or use the key. Sessions last at most one hour. The owner's procedure is in [infra/README.md § Storage buckets](../../infra/README.md#storage-buckets).
- **Backups expiry.** Roadmap PR-11 asks for a 90-day expiry of "current and non-current versions". A 90-day noncurrent expiry would start only when the current version expires, and would keep an export's bytes for about 180 days. That contradicts the §5.6 promise that data deleted at closure leaves the backups within 90 days. A noncurrent version therefore lives one more day: an export is removed about 91 days after it is written. S3 applies lifecycle rules at the next midnight UTC and asynchronously, so the privacy notice (PR-24) should say "about 90 days".
- **Exports.** The Data stack exports each bucket's name and ARN under the names CDK gives an automatic cross-stack reference. The App PRs that use the buckets (PR-20, PR-21, PR-31, PR-42, PR-43, PR-45 and later) import these exports, so they need no further Data deploy. Once an export is imported, the preflight blocks its removal.
- **`Artifacts` is frozen.** It holds the version-pinned SdI TEST trust store. `infra/src/protected.ts` marks it frozen, and the preflight blocks any change to the bucket or to anything under its construct, such as its policy or an added notification, even with owner approval. Tags are the only exception. `infra/test/storage.test.ts` compares the synthesized bucket and its policy with the deployed definitions.
- **The upload origin is domain context.** The `Workspace` CORS rule comes from the profile's `domainName`, so the preflight treats a change to an S3 `CorsConfiguration` like a change to the API CORS origins: owner approval plus `--allow-domain-change`.

## Consequences

- Test, draft, pre-send, voided and unsent documents are never locked, so data deleted at closure disappears from backups within 90 days, as the privacy notice will state.
- Governance mode allows a documented, audited break-glass erasure where the law requires it.
- `FiscalArchive` is **not** "conservazione a norma"; users are pointed to the free AdE conservation service.
- All new buckets are retained Data-stack resources, deployed with owner approval.
- A break-glass erasure is a deliberate owner action: a temporary `sts:AssumeRole` grant to a named person, the deletion with the bypass header, the grant's removal, and an audit entry. CloudTrail records the `AssumeRole` call. Object-level deletes appear in CloudTrail only if S3 data events are enabled for the bucket, which is an account-level decision (roadmap §4.9).
- Lifecycle expiry is not exact: S3 rounds to the next midnight UTC and removes objects asynchronously. User-facing promises say "about".

## Sintesi (IT)

Quattro classi di archiviazione: `Workspace` (non bloccato, con scadenze per prefisso), `FiscalArchive` (Object Lock solo per gli originali fiscali live e le ricevute, copiati all'esito SdI definitivo, più l'audit), `Backups` (scadenza 90 giorni) e `ProviderInbox` (90 giorni). Documenti di test, bozze e documenti non inviati non vengono mai bloccati. `FiscalArchive` non è conservazione a norma.

**Implementazione (PR-11).** I tre bucket dello stack Data sono conservati (`Retain`), privati, solo TLS, cifrati con la `DataKey` e senza notifiche S3.

- **`Workspace`:** senza versioning. Le scadenze sono: `test/` 90 giorni, `renders/` e `prepared/` 400 giorni, `imports/` 30 giorni, `downloads/` 7 giorni, upload multipart incompleti dopo 1 giorno. Il CORS ammette solo `POST` (upload con presigned POST) da `https://openfatture.com`.
- **`FiscalArchive`:** Object Lock attivo dalla creazione, **senza retention predefinita**, con versioning e senza lifecycle. Chi scrive imposta la retention per singolo oggetto, in modalità `GOVERNANCE`. La bucket policy nega `s3:BypassGovernanceRetention` a tutti tranne al ruolo di emergenza (break-glass) `openfatture-<stage>-fiscal-archive-break-glass`, e nega la modalità `COMPLIANCE`, che renderebbe impossibile una cancellazione imposta dalla legge. Nessun utente o ruolo può assumere il ruolo di emergenza: il titolare concede l'accesso solo per una cancellazione documentata, poi lo revoca.
- **`Backups`:** con versioning. Le versioni correnti scadono dopo 90 giorni, quelle non correnti un giorno dopo. Un export sparisce quindi circa 91 giorni dopo la scrittura, e l'informativa privacy (PR-24) dirà "circa 90 giorni".
- **Export e `Artifacts`:** nomi e ARN dei bucket sono esportati per le PR dello stack App. Il bucket `Artifacts`, che contiene il trust store SdI di TEST, è congelato: il preflight blocca qualunque modifica al bucket e alla sua policy.
