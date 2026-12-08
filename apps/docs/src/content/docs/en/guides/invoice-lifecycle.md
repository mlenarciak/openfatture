---
title: 'The invoice lifecycle'
description: "How an invoice moves through OpenFatture's API: draft, validate and preview, then finalize, send, reopen or void."
fiscal: true
last_reviewed: 2026-12-08
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
---
:::note[Work in progress]
This page grows with the API. Drafts, validation, preview, finalize, reopen, void and the XML file are available now. Sending through SdI comes next.
:::

An invoice belongs to one company and one mode, test or live. In test mode nothing reaches SdI.

## Draft

`POST /v1/invoices` creates a **draft**. OpenFatture derives it from what you send and the company's fiscal profile: for a flat-rate (forfettario) professional, the lines without VAT and their Natura, the INPS 4% recharge, the stamp duty line when it applies, and the required wording. `defaults_applied` lists each value set this way, with its source. A draft has no number and can be changed freely (`PATCH`, with `If-Match`) or deleted.

You can send back the whole invoice you read: OpenFatture ignores the computed fields and drops the lines it added itself, so the stamp duty line is never duplicated.

When the company profile or the customer changes, a draft shows `derivation_stale: true`; the next change derives it again.

## Check before you commit

- `POST /v1/invoices/preview` shows the invoice as it would be stored. With `target_total` it finds the unit price that gives an exact total.
- `POST /v1/invoices/validate` also builds the FatturaPA file and runs the checks SdI runs, with a placeholder number. It answers `valid: false` with every error rather than failing.

## Finalize

`POST /v1/invoices/{id}/finalize` gives a draft its number and fixes it. OpenFatture derives the draft once more as of today (a draft without a fixed date takes today's date), takes the next number of its series for the calendar year, builds the FatturaPA file, runs the checks SdI runs and stores the file. The number and the invoice are saved together: two invoices finalized at the same moment never get the same number, and no number is skipped.

- The default series is `FV`; a draft can name another series of the company with `series`. Numbers start again at 1 each year (or at the number you gave when you signed up, for the current year).
- A date earlier than the last finalized invoice of the series is allowed, with a `numbering.date_order` warning: whether numbers must follow dates is an open question for your accountant, and a separate series for deferred invoices avoids it. A date in the future, or in another year than the number's, is refused (`422`).
- In live mode the company must have activated live mode first (`403 live_mode_not_activated`).
- If many invoices of one series are finalized at once, a request may answer `503` with `Retry-After`: retry it.

`GET /v1/invoices/{id}/xml` downloads the file. The `OpenFatture-Artifact: canonical` header says it is the file built at finalize; the file actually sent to SdI comes with sending. In test mode the file's first Causale says it is a test document: never send it.

## Reopen and void

A finalized invoice that was not sent can be changed or withdrawn:

- `POST /v1/invoices/{id}/reopen` makes it a draft again, as a new revision, with the same number. Change it, then finalize it again: it keeps its number. A reopened draft cannot be deleted.
- `POST /v1/invoices/{id}/void` withdraws it and frees its number, which the next finalize takes. This works only while it holds the latest number of its series and year; otherwise the answer is `409 void_not_highest`, and the invoice must be sent (a credit note corrects it later).

## Summary

`GET /v1/invoices/summary?year=2026` counts the year's invoices by status and adds up the numbered ones (`document_total`, and `revenue_effect`, where a credit note counts negative).

## Send (coming next)

Sending hands the file to SdI, through the sandbox in test mode, and the invoice follows SdI's outcome until it is `delivered`.
