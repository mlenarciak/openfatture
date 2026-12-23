---
title: Connect a software provider
description: Grant a third-party application limited access to one company, review its usage and disconnect it without losing invoices.
sidebar:
  order: 2.7
---
The customer owns the company. An installation (`ins_…`) is a revocable grant for **one company and one mode**. Each key attached to it is a separate caller. Two customers using the same software have different grants, credentials and histories. Adding a third customer gives the provider no access to it.

## Authorize a test integration

1. As the company owner open **Developers → Apps and usage → Connect an app** in test. Verify the provider and intended destination directly. The publisher name is your label. OpenFatture does not certify the publisher.
2. Review the permissions and expiry. Start with read access. Add draft, issue, send and incoming access only as needed. An administrator can inspect installations. Only a company owner can connect, issue or rotate an attached secret, or disconnect.
3. Select **Create app key** on that installation. Narrow its permissions and choose an expiry within the grant. Save the secret once, on the provider's server through a secure handover. Never give the provider your login, a management credential or an independent company key.

## API sequence for the owner

A signed-in owner session selects `OpenFatture-Company` and `OpenFatture-Mode: test`. [Create the grant](/docs/en/api/operations/create-app-installation/) with `POST /v1/app_installations`. Use an opaque unique reference per integration. Here the owner deliberately leaves the grant open-ended and sets an expiry on the key below.

```json
{
  "name": "Orders",
  "publisher": "Example Software",
  "reference": "orders-test-2026",
  "scopes": ["customers:read", "invoices:write", "events:read", "usage:read"],
  "expires_at": null
}
```

An identical retry returns the existing grant including its current status. Changing the terms for the same reference gives `409 installation_conflict`. To replace a grant, disconnect it and use a new reference. Use `GET /v1/app_installations` and [GET by ID](/docs/en/api/operations/retrieve-app-installation/) for the authorizing person, expiry and status.

Using the owner session and the same company, [create a company key](/docs/en/api/operations/create-api-key/) at `POST /v1/api_keys`. Replace the sample ID. Provide a fresh `Idempotency-Key` for the key creation. Only the first successful response contains the secret.

```json
{
  "installation": "ins_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "name": "Orders reader",
  "mode": "test",
  "scopes": ["invoices:read", "usage:read"],
  "expires_at": "2030-01-01T00:00:00Z"
}
```

The app verifies `credential.company`, `credential.installation`, `credential.livemode` and `credential.scopes` at `GET /v1/me` before use. A write permission implies reading its resource. No app can change company settings, grant management permissions or issue more keys. This flow has no global provider credential or automatic invitation.

For [webhooks](/docs/en/api/webhooks/), create the endpoint **using an attached app key** with `webhooks:write` and permission to read the resource. Only that installation’s endpoints and deliveries appear to the app. A paused endpoint retains its app binding. Use a separate company credential for customer-owned destinations. Events, deliveries and invoice outcomes have independent identifiers.

## Reconcile activity

[GET /v1/usage](/docs/en/api/operations/list-usage/) takes `period=YYYY-MM` in Europe/Rome. Optionally add `installation=ins_…`. Owners, administrators, accountants and explicitly authorized company keys with `usage:read` can inspect the ledger. An app with this permission sees only its own records. Keep filters fixed and follow `next_cursor` through empty pages. Add `page_units` across all pages. Review recent periods again after late arrivals.

| Record | Treatment |
| --- | --- |
| `outbound_queued` | First committed send for an invoice ID. The original calling key and grant keep attribution through any later rejection, retry or receipt. |
| `inbound_received` | One distinct incoming file, regardless of body count. Actual SdI deliveries belong to the company. |
| Test | Simulations show zero units. |
| Imports, drafts, callbacks, later attempts, late receipts | No additional units. |

All rows have `chargeable: false`. Production measurements start when this feature is deployed. They neither prove issuance nor create charges. There is no balance check on incoming evidence.

## End the relationship

Filter `GET /v1/api_keys?installation=ins_…` and review any independent keys, teammates and endpoints separately. Save the customer’s [history](/docs/en/api/history/) and reconcile open work. Use **Disconnect** or [DELETE /v1/app_installations/{id}](/docs/en/api/operations/revoke-app-installation/) with the current `If-Match`.

The grant stays in history. Current and overlapping secrets stop authenticating. New app writes check the grant again at commit. Future webhook attempts stop. An HTTP request already sent cannot be recalled. Queued invoice work and incoming receipts continue for the customer. Independently issued credentials, people and customer webhooks remain active until separately revoked.
