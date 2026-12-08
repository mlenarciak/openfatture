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
This page grows with the API. Drafts, validation and preview are available now. Finalize, reopen, void and the XML file come next, then sending through SdI.
:::

An invoice belongs to one company and one mode, test or live. In test mode nothing reaches SdI.

## Draft

`POST /v1/invoices` creates a **draft**. OpenFatture derives it from what you send and the company's fiscal profile: for a flat-rate (forfettario) professional, the lines without VAT and their Natura, the INPS 4% recharge, the stamp duty line when it applies, and the required wording. `defaults_applied` lists each value set this way, with its source. A draft has no number and can be changed freely (`PATCH`, with `If-Match`) or deleted.

You can send back the whole invoice you read: OpenFatture ignores the computed fields and drops the lines it added itself, so the stamp duty line is never duplicated.

When the company profile or the customer changes, a draft shows `derivation_stale: true`; the next change derives it again.

## Check before you commit

- `POST /v1/invoices/preview` shows the invoice as it would be stored. With `target_total` it finds the unit price that gives an exact total.
- `POST /v1/invoices/validate` also builds the FatturaPA file and runs the checks SdI runs, with a placeholder number. It answers `valid: false` with every error rather than failing.

## Finalize, reopen, void (coming next)

Finalizing gives the invoice its number in the series for the calendar year and stores its FatturaPA file. A finalized invoice that was not sent can be reopened (it keeps its number) or, if it holds the latest number of its series, voided so the number is used again.

## Send (coming next)

Sending hands the file to SdI, through the sandbox in test mode, and the invoice follows SdI's outcome until it is `delivered`.
