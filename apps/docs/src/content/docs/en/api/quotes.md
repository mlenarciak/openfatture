---
title: From a quote to one draft
description: Save reviewed terms, record the buyer’s response and recover a conversion after a lost reply.
sidebar:
  order: 4.12
---

A quote has a commercial reference and an expiry. It creates no invoice number, payment, receivable, email or SdI transmission. Conversion creates one editable, unnumbered invoice draft. The quote remains in the same company and mode.

## In the app

1. Open **Quotes → New quote** in the right business. Enter the customer and lines. You can enter the recipient just for this offer. Prices include only the taxes shown in the preview.
2. Check the preview, choose a unique reference and an expiry, then confirm. Download the original PDF to share it yourself. Look up the current status before using an old copy.
3. In **Record a decision**, choose the outcome, source and date. Select the evidence file (up to 32 MiB). Your browser sends only its SHA-256 digest. Verify the decision and the authority of the person who gave it. Retain the original yourself. Confirmation is final.
4. Filter by **Ready to convert**, open the accepted quote and confirm **Create invoice draft** once. If a response goes missing, reopen the quote. Follow **Open invoice** to review the draft, its terms and its link back to the quote. A warning identifies later changes. Deleting the draft leaves the conversion recorded.

## Separate sales duties

| Task | Required company scopes |
| --- | --- |
| [List quotes](/docs/en/api/operations/list-quotes/) or [inspect one](/docs/en/api/operations/retrieve-quote/) | `quotes:read`. Either of the two other quote scopes also grants this read. |
| [Prepare an offer](/docs/en/api/operations/create-quote/) | `quotes:write` and `invoices:read` for preview and creation |
| [Record the outcome](/docs/en/api/operations/record-quote-decision/) | `quotes:decide` |
| [Make a draft](/docs/en/api/operations/convert-quote/) | `quotes:write` and `invoices:write` |

A saved customer ID requires `customers:read` on preview, creation and conversion. `invoices:write` includes `invoices:read`. A read of a quote can reveal addresses, tax details, payment instructions and evidence digests. Give these scopes only to people or applications that should see those details.

Owners, admins and approvers can perform all four tasks. Accountants can read. A member with unrestricted invoice access can prepare and convert. Attesting to a decision requires an explicit grant for that member. Scoped employees must have each required permission. Viewers, agents, account keys and unrestricted legacy keys cannot use these endpoints.

## Exercise in a sandbox

1. Choose a [test S.r.l.](/docs/en/api/first-sale/) and a separate company test key with the required permissions. Use a fictional buyer. Preview the intended sale with [POST /v1/invoices/preview](/docs/en/api/operations/preview-invoice/). Leave out `date` for today in Rome. Use a positive TD01 sale under RF01 or RF19. Additional regimes, public administration and health services outside SdI are excluded.
2. Check the buyer, prices, taxes, any stamp duty and payment terms. Save the original **request** as `offer`. Use the preview’s `review_hash`, a stable case-sensitive commercial reference such as `OFF-2026-07`, and a `valid_until` date no earlier than today. Submit those four fields to `POST /v1/quotes`. The first call returns 201 and a `qte_…` ID. Keep the `quote_sha256` returned with the frozen terms.
3. Record the decision at `POST /v1/quotes/{id}/decisions`. The following body illustrates the shape. Replace both digests and the date. Use the SHA-256 of your privately held correspondence. Never upload the original here.

```json
{
  "action": "accept",
  "channel": "email",
  "occurred_on": "2026-12-07",
  "quote_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evidence_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "evidence_checked": true
}
```

The caller reports an acceptance, a refusal (`decline`) or a withdrawal (`withdraw`). OpenFatture does not authenticate the buyer or validate a signature. Keep the source evidence and check authority separately. The decision must have occurred on or after the offer date and by today. Record it before the end of `valid_until` in Rome. The first decision is final. An unanswered offer becomes `expired`. A timely acceptance can convert later.

4. Compare the accepted terms again. Send `decision.decision_sha256`, the desired invoice date between acceptance and today, and the exact `offer.totals.document_total` to `POST /v1/quotes/{id}/draft`.

```json
{
  "decision_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "date": "2026-12-08",
  "expected_total": "122.00",
  "terms_checked": true
}
```

Fetch `GET /v1/invoices/{conversion.invoice}` separately. Check `origin_quote.id` and compare `origin_quote.draft_review_hash` with the current invoice’s `review_hash`. A difference indicates a change since conversion. Reconfirm any agreed changes before starting the [usual issue and send process](/docs/en/api/first-sale/#check-the-result).

## Download the original offer

[GET /v1/quotes/{id}/pdf](/docs/en/api/operations/retrieve-quote-pdf/) requires `quotes:read`. Set `Accept-Language` to `it` or `en`. The PDF uses the original parties, validity and terms, even after expiry, withdrawal or conversion. Read the current status before sharing. The document omits the payment IBAN, customer email field, internal metadata and decision evidence. Notes and line descriptions are printed. Every test page is marked.

With hosted storage, add `?redirect=false` and download the temporary URL without credentials within five minutes. Check the bytes against `sha256` in the link response. The printed `quote_sha256` identifies the terms and stays the same across languages. Local storage streams `application/pdf` directly. A download never sends the offer to its recipient.

## Recover a reply

Repeat the exact request with the same actor, company and mode. Creation returns 200 with the current quote on replay. A repeated decision or conversion returns the same saved evidence or link. A different actor can read with permission. Changing an existing reference, decision or conversion returns `409 quote_conflict`. Check the saved quote before doing anything else.

- A changed profile, saved buyer or recalculated terms block conversion. Check any validation errors. Review a replacement offer under a new reference if necessary.
- An existing `client_reference_id` on another invoice blocks conversion with `duplicate_client_reference`. No draft or link is committed.
- Editing or deleting the resulting draft never frees the quote for a second conversion. A deleted invoice returns 404. Decide how to proceed with the customer before preparing a replacement.
- Filter `GET /v1/quotes?status=accepted` for work awaiting conversion. Follow `next_cursor` through empty pages until `has_more` is false. Reload to see recent decisions. Creating the draft emits the regular `invoice.created` event. Quote evidence stays out of that event.
