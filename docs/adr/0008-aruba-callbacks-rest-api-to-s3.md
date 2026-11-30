# ADR-0008: Aruba callbacks through a REST API that writes directly to S3

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** D-08 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** SEC-07, SEC-04
- **Roadmap items:** PR-51 (with the `ProviderInbox` bucket); open question Q-2

## Context

Aruba posts callbacks of up to about 6.7 MB of base64 JSON, above Lambda's 6 MB synchronous payload limit [V: R:aruba-api §10.4]. Aruba drops an event after 5 failed retries, so the body must be stored durably before the reply. A Fargate receiver would cost about $20–30 per month.

## Decision

Roadmap [§4.2.6](../roadmap.md#426-callbacks-decision-d-08):

1. `hooks.openfatture.com` is a regional API Gateway **REST API** (10 MB payload) with a direct **S3 PutObject service integration**. The raw body is written to `ProviderInbox` (KMS-encrypted) **before** the 200 reply; an S3 failure returns 500, so Aruba retries.
2. **Authentication:** a resource policy that allows only Aruba's published source IPs, plus a REQUEST Lambda authorizer that compares the `Authorization` header in constant time with a hash held in Secrets Manager (no caching).
3. **Processing:** S3 Object Created → EventBridge → the `ingest` Lambda, which reads from S3 (no payload limit), parses strictly in the fatturapa worker, dedupes, and routes by `ROUTE#` pointers that exist only for verified companies with active bindings. Unknown VATs go to quarantine with an alarm.
4. A terminal status or an inbound invoice is **confirmed through the Aruba API** before it changes fiscal state. Polling stays as reconciliation.
5. The prod stage exposes only `/aruba/prod/*`; a DEMO receiver exists only in the optional dev stage (SEC-07).

## Consequences

- `ProviderInbox` is a new retained Data-stack bucket (owner approval), with a 90-day expiry; fiscal content is copied to `FiscalArchive` before then ([ADR-0021](0021-storage-classes-and-retention.md)).
- The hooks domain needs a DNS record (owner approval).

## Sintesi (IT)

Le notifiche push di Aruba arrivano a `hooks.openfatture.com`, una REST API che salva il corpo grezzo direttamente su S3 prima di rispondere, così non c'è il limite di 6 MB di Lambda. L'accesso è limitato agli IP di Aruba e a una chiave confrontata in tempo costante; l'elaborazione avviene dopo, tramite EventBridge, con conferma via API prima di ogni cambio di stato fiscale.
