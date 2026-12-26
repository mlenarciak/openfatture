---
title: Webhooks and event recovery
description: Receive signed updates, verify the original bytes, recover a missed outcome and inspect one delivery without sending an invoice again.
sidebar:
  order: 2.6
---
A successful `send` request can still leave the final outcome pending. Return to your app and let an endpoint receive the updates. For example, watch `invoice.submitted` for channel acceptance and `invoice.delivered`, `invoice.not_delivered` or `invoice.rejected` for an outcome. A webhook describes a change. Retrieve the latest resource before deciding what to do.

## Register a receiver

In **Developers → Webhooks**, select **Add endpoint** for the current business and mode. An owner or admin can also use a dedicated [company key](/docs/en/api/keys/) with `webhooks:write` and permission to read every requested resource, such as `invoices:read`. Give `webhooks:replay` separately for recovery and `events:read` for polling. Both webhook permissions allow inspecting the log. Agent keys and account keys cannot manage webhooks. A revoked or expired authorization stops future attempts.

```http
POST /v1/webhook_endpoints HTTP/1.1
Host: api.openfatture.com
Authorization: Bearer <test-api-key>
Content-Type: application/json

{
  "url": "https://hooks.example.com/openfatture",
  "description": "ERP",
  "enabled_events": ["invoice.delivered", "invoice.not_delivered", "invoice.rejected"]
}
```

Replace the address and key. Use a public DNS name over HTTPS on port 443, with no credentials, query, redirect or fragment. Keep secrets out of the path. There are up to 16 unique endpoints per business and mode. The URL is fixed. Add a new endpoint to change it.

The `201` response contains the `secret` once. Store it in a secret manager. If the reply is lost, check `GET /v1/webhook_endpoints` and rotate the key on the existing endpoint. Use its ETag as `If-Match` on changes, rotation and removal. With `POST /v1/webhook_endpoints/{id}/roll_secret`, `{"overlap_seconds":3600}` signs with both secrets for an hour. Use zero immediately after a compromise. A second rotation retires the oldest key.

Choose **Send test event** or call `POST /v1/webhook_endpoints/{id}/test`. This sends `webhook_endpoint.test` to that address even in test mode. It never submits an invoice. Open **Delivery log** to see attempts and response codes.

## Verify the exact bytes

Use [Standard Webhooks v1](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). Install `standardwebhooks` for the Node.js example below. Pass the untouched body as a Buffer and lower-case header names. The library checks `webhook-signature`, `webhook-id` and `webhook-timestamp` together, including timestamp tolerance. Keep your clock synchronized. Never serialize parsed JSON to reconstruct the body.

```js
import { Webhook } from "standardwebhooks"

const verifier = new Webhook(process.env.OPENFATTURE_WEBHOOK_SECRET)

export async function receive(rawBody, headers, inbox) {
  let event
  try {
    event = verifier.verify(rawBody, headers)
  } catch {
    return 400
  }
  if (event.id !== headers["webhook-id"] ||
      event.company !== process.env.OPENFATTURE_COMPANY ||
      event.livemode !== (process.env.OPENFATTURE_MODE === "live")) {
    return 403
  }
  await inbox.putIfAbsent(event.id, event)
  return 204
}
```

Implement `inbox.putIfAbsent` as an atomic durable insert keyed by event ID, with successful duplicates returning normally. Respond with the returned status and use a 5xx if persistence fails. Process the inbox asynchronously. Acknowledge within six seconds. Keep deduplication records for at least 30 days.

- `id` stays the same on retries and replays. `openfatture-delivery` is an unsigned diagnostic header. A replay has its own delivery ID.
- `company`, `livemode`, `api_version`, `type` and `created` identify the context. `data.id` identifies the resource. `data.version` may be null. When available, `data.revision` identifies the invoice revision and `data.attempt` the transmission attempt number. For `sdi_notification.received`, fetch the invoice named by `data.id`. For a test it identifies the endpoint.
- Delivery can repeat or arrive out of order. Avoid deriving invoice state from the order of callbacks. Response bodies are discarded.

## Rehearse late and repeated callbacks

Download [the exercise](/docs/examples/event-recovery.mjs) and [the synthetic events](/docs/examples/event-recovery.json) into the same directory. With Node.js 22, run `node event-recovery.mjs`. No setup, keys or network are needed. The unsigned fixtures start **after** signature verification. Keep the signature check on real requests.

Each case has the public `events`, the order in which the consumer sees them in `arrivals` and an `expected` result. For each new event, `read` contains the relevant fields from a simulated invoice lookup. It can already reflect a later state. The earlier-attempt example also includes a slow reply. Use the same records to test your own consumer.

| Case | Expected result |
| --- | --- |
| `out_of_order` | Delivery arrives first. Four different events survive, even when three share a version and timestamp. |
| `missing_webhook` | Polling finds MC. The invoice is issued and delivery failed. Check customer follow-up. |
| `duplicate` | Two unique events and two repetitions leave one rejected invoice. |
| `earlier_attempt` | Attempt two delivered. Ignore the older read from the failed attempt. |
| `late_receipt` | A submitted invoice reaches delivered twelve hours later on the simulated clock. |

Use an atomic inbox key of company, mode and event ID for both transport methods. A worker calls `GET /v1/invoices/{id}` using the business and mode authorized for that consumer. Save the invoice only if its version is newer. If a read is behind the event, retry the read. Investigate different values at the same version. Mark work complete with the state update in one transaction. Retry an unfinished row after a crash. The in-memory example resets on exit.

## Get an email when a receiver stops

Select the business and mode. Open **Developers → Webhooks**, choose the email language and press **Enable alerts**. Use **Check status** for the last check or attempt. **Turn off alerts** applies to you alone. A deployment without this service hides the controls until it is available, unless you already made a choice.

The direct company owner can check `GET /v1/webhook_notifications` using their session, `OpenFatture-Company` and `OpenFatture-Mode`. Each owner decides independently in each company and mode. Read `available` first. The service is off by default. API keys and administrators cannot manage someone else's alerts.

When available, send `POST /v1/webhook_notifications` with the version you just read. The first preference starts at zero.

```json
{ "version": 0, "enabled": true, "locale": "en" }
```

**Even in test this can send real email.** You cannot specify a recipient. The worker checks your current verified sign-in mailbox again before sending. The message asks you to review Webhooks. It contains no customer details, endpoint addresses or links. A changed owner grant requires a new opt-in.

The first check includes existing automatic disables. A manual pause does not qualify. The worker groups issues across endpoints in this company and mode, checks about every 15 minutes and waits at least an hour after an attempt during continuous enrollment. Check `last_checked_at`. If `verification_pending` is true the worker will check the mailbox again while the issue persists. `last_result` reports provider acceptance (`accepted`) or an uncertain attempt (`unconfirmed`). Neither proves delivery. An uncertain attempt is never resent automatically for the same incident.

Set `enabled` to `false` with the current version and locale to stop future attempts, even if the deployment is off. An already reserved message may still arrive. On a conflict, read again before changing your preference. Alerts never restart delivery or replay an event.

## Recover a missing update

1. Query `GET /v1/webhook_deliveries?endpoint=we_…` for the latest attempts. A 2xx succeeds. HTTP 410 disables a destination. Other failures retry after approximately 5 seconds, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours and then daily. Repeated failures slow down delivery and can disable the endpoint after five days.
2. Check the URL and authorization. A pause can cancel pending deliveries. Re-enable explicitly with `PATCH /v1/webhook_endpoints/{id}` and `{"status":"enabled"}` after verifying who controls the destination. An in-flight request may finish.
3. For an existing delivery use `POST /v1/webhook_deliveries/{id}/replay`. For an event missed during a pause, use `POST /v1/events/{id}/redeliver` with `{"endpoint":"we_…" }`. The current subscription must include the event. **Neither operation sends the invoice again.**
4. Without a webhook, poll `GET /v1/events?type=invoice.delivered&since=2026-12-01T00:00:00Z`. Use a recent UTC instant. Follow `next_cursor` with unchanged filters even on an empty page. Read oldest first, save each event durably, then resume with `after=evt_…`. Periodically overlap time windows using `since` and deduplicate by ID to catch concurrent commits. After 30 days reconcile against the underlying resources. Test pings are excluded from this feed.

See the [API reference](/docs/en/api/reference/) for the complete event list, filters and permissions.
