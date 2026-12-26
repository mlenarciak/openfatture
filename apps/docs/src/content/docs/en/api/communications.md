---
title: Copies and reminders
description: Preview a fixed customer message, capture it in a test mailbox and hand an unsent draft to your local email client after checking current balances.
sidebar:
  order: 4.81
---

An invoice can be issued, a courtesy email can be delivered, and a balance can still be open. Track each fact separately. OpenFatture never contacts the customer through these routes. Only the operator's mail client can send a draft.

## From an invoice

In **Invoices**, open an issued document and expand **Messages and activity**. The timeline shows when each event was recorded, from transmission through payment. Payments and external outcomes also have a separate reported date. When a matching receipt is available, jump to the files for that attempt. Choose **Show more activity** to load earlier entries.

Select the type and language. Click **Preview message** and check the details. In test, save the message and return to **Invoices → Test mailbox**. In production, prepare the draft and select **Download draft (.eml)** in the timeline. Record an external outcome only after checking the evidence. The browser reads the file locally and sends its digest.

## Permissions

Assign `invoices:read` with `communications:read` to see correspondence, or `communications:write` to preview and prepare messages, download your draft and record external evidence. Write includes read. A payment reminder always needs `collections:read` too. Owners, administrators, approvers and members with the requisite permissions can act. An accountant can read. Use explicit company credentials for an integration. Account, agent and unrestricted legacy keys cannot use these routes.

## Rehearse a copy in test

1. Use a test invoice with a synthetic customer, `email: "accounts@example.invalid"` and `courtesy_copy: true`. Simulate delivery (RC) or non-delivery (MC). The sale must be issued. Rejected, uncertain and pending attempts are ineligible.
2. Call `POST /v1/invoices/{id}/communications/preview` with `{"kind":"courtesy","language":"it"}`. Use `en` for English instructions. The invoice label stays in Italian. `blocked` must be null. Show the exact subject, recipient, body and attachment indication before approval.
3. Post to `/v1/invoices/{id}/communications` with the same kind and language and the token just reviewed. Set the two confirmations only after checking both values.

```json
{
  "kind": "courtesy",
  "language": "it",
  "review_token": "<review_token>",
  "recipient_reviewed": true,
  "content_reviewed": true
}
```

4. Check `status: "captured"` and `GET /v1/test_mail?kind=courtesy`. Only a synthetic `@example.invalid` address appears. The test mailbox never produces an email file. Use the invoice's test PDF for inspection.
5. Read `GET /v1/invoices/{id}/communications?kind=courtesy`. Both lists support `limit` and `cursor`. A cursor belongs to its company, mode, list and kind.

An identical retry by the same actor returns the same ID with its current status. A company can prepare one message per invoice and kind per Rome day and at most 50 per mode each day. Cancellation still uses the slot. On HTTP 409, reload history and review again. Never infer that a new request is safe from an interrupted response.

## When to stop

- The invoice must have a single usable email. A changed or deleted saved contact blocks preparation. Never substitute a different address in the request or overwrite an issued invoice. A copy requires the effective courtesy flag. An explicit opt-out blocks both kinds.
- For a reminder use `kind: "reminder"` on the same routes. Check the [current balance](/docs/en/api/collections/) first. Only delivered, overdue sales with an outstanding amount qualify. Holds, unconfirmed credits and settlement stop reminders. A reminder includes the remaining amount and due date, without links or attachments.
- A bounce or complaint blocks new drafts to that address throughout the selected company and mode. There is no automatic reset. Resolve the cause before using any other channel.

## Live handoff

The active company must have a verified VAT number and the invoice must match its issuer. A live message starts as `prepared`. Only the preparing user or key can read `GET /v1/invoices/{id}/communications/{message}/draft` on the same Rome day while the reviewed conditions still hold. OpenFatture checks access, suppression, the invoice, the saved buyer and any balance again. A copy includes the invoice PDF.

Write the returned `eml` as ASCII without changing CRLF. Check `bytes` and `sha256` before saving the private file. The PDF has a separate `attachment_sha256`. Open the unsent draft in a trusted mail client that supports editing email files. Check the sending account, recipient, attachment and current balance immediately before sending. Discard stale files. Already downloaded copies cannot be recalled. Keep the payload and URLs out of logs.

## Record an observation

Send `POST /v1/invoices/{id}/communications/{message}/observations` with the current version and a reviewed outcome from the external client. In test use a synthetic receipt. Keep the original proof separately.

```json
{
  "version": 1,
  "status": "sent",
  "observed_on": "2026-12-07",
  "evidence_reviewed": true,
  "evidence_sha256": "<SHA-256 of the proof in lowercase hex>"
}
```

Use `sent`, `failed` or `cancelled` first. Only cancellation needs `evidence_sha256: null`. After sending, record `delivered`, `failed`, `bounced` or `complaint`. A complaint may also follow delivery. Dates must be in order, from the preparation day through today in Rome. History retains the operator, proof digest and recorded time. `delivery_verified` stays false. These observations never alter SdI, collect money or automatically send another message.
