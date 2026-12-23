---
title: Open items and payments
description: Track customer receipts and supplier payments separately from delivery, record installments and correct a mistake without deleting history.
sidebar:
  order: 4.8
---
An issued invoice can be unpaid. In **Open items** choose **Customer receipts** or **Supplier payments** and open the document. Check the original amount, credits, cash and remaining balance. This is a EUR bookkeeping tool. Recording a payment never transfers money, sends an email or changes an invoice, an SdI outcome or the approved purchase.

To prepare a copy or a reminder see [Copies and reminders](/docs/en/api/communications/).

Use [bank statement entries](/docs/en/api/statements/) for the posted bank data behind your records.

## Start with the test company

Use a company key with `collections:read` and either `invoices:read` (customers) or `received_invoices:read` (suppliers). `collections:write` includes balance reads and permits entries, reversals and holds. Grant these scopes explicitly. Accountants have read access.

1. Approve the [€122 example purchase](/docs/en/api/purchases/). Use its `pur_…` ID. For a sale use a confirmed `inv_…` invoice or debit note.
2. Read `GET /v1/open_items?side=payable&state=all`. Without filters you see open receivables. Follow `next_cursor` through empty pages, keeping filters fixed. Use `overdue`, `review` or `settled` to narrow the results.
3. Read `GET /v1/open_items/{id}` immediately before the decision. Keep its `balance_token` and verify the counterparty, EUR amount, holds and credits.
4. To record €40.50 of the example, use `POST /v1/purchases/{id}/payments`. For sales use `POST /v1/invoices/{id}/payments`. Substitute the current token. The date must be between the document date and today in Rome.

```json
{
  "action": "record",
  "date": "2026-12-03",
  "amount": "40.50",
  "method": "transfer",
  "reference": "purchase-18200-part-01",
  "balance_token": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Read again. You should see `paid: "40.50"` and `remaining: "81.50"`. Capture the returned `pay_…` ID. Use a fresh opaque reference for each installment, unique across the company and mode. Never include a bank account, a person's name or an API secret. If the response is lost, resend the **identical** request with the same credential, reference and original token. The first posting returns 201, an exact repeat returns the same posting with 200. On 409, verify the history before taking another action. Never create a new reference just to bypass a conflict.

## Reverse an entry or pause collection

Read `GET` on the same payments path, newest first. To correct a mistake, post `action: "reverse"` with `reverses` set to the payment ID, a `reason` (for example `wrong_document`), a new `reference`, a new `balance_token` and a `date` on or after the payment date. Omit amount and method. Reversals are full and unique. Subtract their positive amounts from booked cash. The original shows `reversed_by`. Record the corrected amount separately.

For a dispute, call `POST /v1/open_items/{id}/holds` with the token and `reason: "dispute"`. Release with a fresh token and `reason: null`. A hold blocks new payments and reminder eligibility while allowing a reversal. Only a delivered overdue sale with an open balance and no hold or unresolved credit can be `reminder_eligible`. Check this flag again before any external communication. No reminder is dispatched here.

If a payment has [statement matches](/docs/en/api/statements/), release them before a clerical reversal. A real return keeps the original matches. Match its reversal to a separate bank entry in the opposite direction.

## Apply a credit once

For an imported sale, use [historical credit review](/docs/en/api/history/) and its dedicated draft endpoint. The original does not have an OpenFatture invoice ID. The period export lists its correction under `unallocated_credit` so the accountant can reconcile the earlier receivable separately.

When drafting a partial credit, send one 1-based `origin_lines` entry for each replacement line, in order. Match the VAT treatment. Copying all lines or an unambiguous VAT match can supply links automatically. Without a unique match, omitted links give only VAT-summary and total protection. Explicit links also check the source line's remaining basis. Numbering reserves the credit atomically. Only confirmed issued credits reduce the amount due. Pending or unmatched reservations set `credit_review`. Older unlinked reservations need review. A balance with more than 64 simultaneous links fails closed.

A credit after payment can produce `excess`. Reconcile it before recording a return. Monitor signed [webhooks](/docs/en/api/webhooks/) for `receivable.updated` and `payable.updated` for payments and holds. Watch invoice outcomes separately for credit changes. Always fetch the current balance by ID.

To reproduce the figures for a given month, [prepare and verify a monthly report](/docs/en/api/period-exports/).
