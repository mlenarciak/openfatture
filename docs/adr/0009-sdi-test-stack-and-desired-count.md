# ADR-0009: Keep the SdI TEST stack and control its desired count

- **Status:** Accepted. Any teardown of the stack is an owner decision (Q-17).
- **Date:** 2026-11-30
- **Decision:** D-09 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** none directly; supports ROAD-04 (owner-approved SdiTest deploys)
- **Roadmap items:** PR-06, OPS-C; risk R-01

## Context

`Openfatture-prod-SdiTest` is the direct-SdI TEST reference: its own VPC, an ALB with mutual TLS, a Fargate SOAP receiver and an encrypted inbox. It costs about $47 per month idle and is deliberately termination- and deletion-protected.

The pinned SdI TEST peer certificate expires on **2026-12-05 at 10:24:02 UTC**. After that, SdI TEST calls fail at the ALB and at the receiver pin. The replacement certificate comes from the accreditation kit, which is a human task.

## Decision

1. Keep the stack, TEST only.
2. **PR-06** adds support for overlapping peer pins (old and new during the rotation) and a `sdiReceiverDesiredCount` context value.
3. After the pin rotation, or after the expiry if no replacement arrives in time, set the desired count to 0 outside interoperability test windows, through `sdiReceiverDesiredCount` in an owner-approved SdiTest deploy. The ECS service is never changed by hand. Until PR-06 is deployed, the task keeps running; after the expiry it fails closed. The ALB alone still costs about $24 per month.
4. Trust pins and certificates change only through the reviewed rotation deploy (OPS-C), with owner approval.

## Consequences

- Missing the expiry blocks TEST accreditation work but loses no data (R-01).
- A full teardown stays a deliberate owner decision.

## Sintesi (IT)

Lo stack SdI TEST resta attivo come riferimento per il canale diretto, solo in TEST. PR-06 aggiunge pin sovrapposti e il controllo del numero di task; dopo la rotazione del pin (in scadenza il 5 dicembre 2026 alle 10:24 UTC) il ricevitore va a 0 fuori dalle finestre di test, con `sdiReceiverDesiredCount` in un deploy SdiTest approvato dal proprietario e mai a mano. Prima di PR-06 il task resta attivo e, dopo la scadenza, rifiuta ogni chiamata. Lo smantellamento è una decisione del proprietario.
