---
title: The invoice lifecycle
description: Read the timeline, simulate a rejection, correct a numbered draft and decide when to void an invoice.
sidebar:
  order: 4
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
---
Open **Invoices** and select an invoice for the current business. If it is missing, check dates, status filters, further pages and the business selected on **Home**. To create a sample start with [your first flat-rate invoice](/docs/en/guides/forfettario/).

:::note[Test mode]
Every outcome below is simulated. The software reproduces exchange steps without issuing a fiscal invoice, emailing a customer or recording a payment. For the real channel see the [Italian Revenue Agency’s guide](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html).
:::

Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.

## Before sending

**Save the draft** stores the data without assigning a number. The preview calculates lines and totals. **Check the file** checks the XML with a placeholder number. Repeat the check after changes. If a profile or customer has changed, compare the new preview with the last saved version.

Choose **Finalize…** and review the details before confirming. **Finalize without sending** gives the document a number for its series and year, a date and a downloadable XML file. The initial series is `FV`. A floating date takes the current date in Italy on finalization. You can reopen a finalized, unsent document and retain its number.

## Interpret the status

| Status | What you can do |
| --- | --- |
| Draft · `draft` | Edit, check and save. A reopened draft may already hold a number. |
| Finalized · `finalized` | Download XML, start a test send or reopen to correct it. |
| Sending · `submitting` | An attempt is queued, in progress or being reconciled. Wait before taking action. |
| Awaiting outcome · `submitted` | The simulator received the file. The result is pending. |
| Delivered · `delivered` | Receipt `RC`. The delivery exercise is complete. For a customer abroad check the specific routing message. |
| Non-delivery · `not_delivered` | Receipt `MC`. The simulation treats the invoice as issued even though delivery failed. Do not send again to force delivery. |
| Rejected · `rejected` | Notification `NS`. Read the reason and correct the same invoice. |
| Send failed · `transmission_failed` | Check for an operator hold. If available, correct the file or retry after the issue is resolved. |
| Voided · `voided` | The document remains visible without a number. Editing and sending are disabled. |

The API field `fiscal_issuance` shows `pending` while waiting, `issued` after RC or MC and `not_issued` otherwise in the normal test flow. See [sending via the API](/docs/en/api/invoices/) for technical details.

## Rehearse a delayed receipt

1. Before sending the test invoice, choose **Delayed response**. The simulator schedules delivery in two hours.
2. Once the invoice is awaiting an outcome (`submitted`), you can close and reopen it from **Invoices**. In **Awaiting a receipt**, choose delivery, non-delivery or rejection. Rejection simulates code `00305`.
3. Select **Simulate receipt** once and wait for the screen to update. For example, non-delivery produces an MC on the same attempt. The history also shows the scenario originally requested.

This control is available to senders only while the simulator is waiting for an outcome. If the scheduled result arrives first, check the history again. For other codes or delays, see the [simulator guide](/docs/en/api/sandbox/).

## Correct a rejection

1. Open the timeline and read the notification code, description and any suggested fix. If the page flags an operator intervention, stop and keep the request ID.
2. Choose **Correct and resend**. The invoice returns to draft with its number and date. The app creates a new revision of the same document.
3. Fix the indicated field, check the new total and file and confirm the simulated send. Each send creates a distinct attempt. The earlier attempt stays in the timeline.
4. If you close the page while waiting, reopen it from **Invoices** and check its status before trying again. Avoid creating a second invoice to recover a missing response.

Use the [SdI rejection guide](/docs/en/reference/scarti/) to locate the field and see which checks are available before sending.

## Delete, reopen or void

| Situation | Action and result |
| --- | --- |
| Saved draft without a number | **Delete draft** permanently removes it after confirmation. Save or resolve outstanding edits first. |
| Numbered document to correct, never sent | [Reopen](/docs/en/api/operations/reopen-invoice/) to keep the number. The next finalization generates a fresh file. |
| Highest number in the series and year, never sent | **Void invoice** releases the number for the next finalization. This also works for a reopened draft holding that number. |
| A later number has been assigned | Voiding fails with `void_not_highest`. Reopen if you need to make a correction. |
| At least one send attempt | Voiding is blocked even after rejection. Follow the outcome to correct it. |

Available actions depend on role, mode and state. In live mode the first XML download carries additional restrictions and prevents number release. A PDF download leaves number release rules unchanged. For an already delivered invoice, **Use as template** creates a separate document. The original invoice remains unchanged. Linked credit notes are unavailable in this workflow.

## What the amounts represent

The annual summary totals numbered documents, including rejected invoices and failed sends. Drafts, including reopened drafts, and voided invoices stay out of the amounts. For a partial summary check the list page by page. Delivery status and totals cannot tell you whether a customer has paid.
