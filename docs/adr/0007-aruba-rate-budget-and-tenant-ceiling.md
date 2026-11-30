# ADR-0007: No NAT gateway; a global Aruba rate budget, a send queue and a stated tenant ceiling

- **Status:** Accepted. Revisit if Aruba requires IP allowlisting (Q-7).
- **Date:** 2026-11-30
- **Decision:** D-07 in [roadmap §9.1](../roadmap.md#91-decisions-rationale-recorded-as-adrs-in-pr-01)
- **Review findings:** ARCH-09, API-06
- **Roadmap items:** PR-22, PR-35, PR-44, PR-60; risk R-03; open questions Q-1, Q-3, Q-7

## Context

Aruba publishes limits per source IP (1 sign-in per minute, 12 searches per minute per search family, 30 uploads per minute without a tier) and per account tier: Tier 0 allows 60 invoices per hour and 10,000 per year, the hourly bucket's TTL resets on every request, and reaching the annual limit blocks the account [R:aruba-api §5]. All hosted tenants share the operator's Premium tier. A fixed egress IP would need a NAT gateway and an Elastic IP, about $35–45 per month.

## Decision

1. **No NAT gateway or EIP.** A central DynamoDB token-bucket scheduler enforces the limits **globally** (`auth`, `upload`, `search-out`, `search-in`, `notif-out`, `notif-in`, `download`, `annual`). Global enforcement is strictly more conservative than per-IP limits.
2. **`send` always queues.** The invoice becomes `submitting` with `sdi.phase: "queued"` and an estimated `sdi.scheduled_for`, and `invoice.queued` is emitted. The scheduler drains by legal deadline first, with fair share per company. `send` is refused only when the estimate would breach the 12-day term, with the problem **`429 sdi_deadline_at_risk`**: `retryable: false`, no `Retry-After`, and the estimated `scheduled_for` and the legal deadline in the body. Waiting cannot fix it, so the SDK and the CLI never retry it automatically (roadmap §2.2). On an Aruba 429 the bucket stops; requests are never retried with backoff, because each one extends the TTL.
3. **Stated tenant ceiling**, assuming Tier 0 until Aruba answers (Q-1): **≤ 50 active Aruba bindings and ≤ 8,000 Aruba-sent invoices per year**, with a tier upgrade or a second Premium triggered at 70% of either figure. Sweep lag is exported as a metric and alarmed at 30 minutes.
4. The ceiling, budgets and queue behaviour are published on the hosted-quotas docs page (PR-60). `manual` sends consume no Aruba budget.

## Consequences

- Readiness (`GET /v1/company/readiness`) exposes the remaining budget and the queue estimate.
- Tier consumption alarms at 70% and 90% of the annual limit (R-03).

## Sintesi (IT)

Niente NAT gateway: i limiti di Aruba sono applicati a livello globale da uno scheduler su DynamoDB, in modo più prudente dei limiti per IP. L'invio entra sempre in coda e viene smaltito per scadenza legale, con equità tra aziende; se la stima supera il termine di 12 giorni l'invio è rifiutato con `429 sdi_deadline_at_risk`, che non si ritenta in automatico. Con il Tier 0 il servizio ospitato dichiara un tetto di 50 collegamenti Aruba e 8.000 fatture Aruba l'anno, con soglia di upgrade al 70%.
