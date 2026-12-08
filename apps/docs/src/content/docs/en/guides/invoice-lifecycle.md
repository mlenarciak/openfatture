---
title: 'The invoice lifecycle'
description: "How an invoice moves through OpenFatture's API: draft, validate and preview, then finalize, send, reopen or void."
fiscal: true
last_reviewed: 2026-12-08
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025
---
:::note[Work in progress]
This page grows with the API. Drafts, validation, preview, finalize, reopen, void, the XML file and sending in test mode (through the sandbox) are available now. Live sending comes next.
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
- A date in a year before you started using OpenFatture is refused too (`422 numbering.year_not_open`): that year's numbers were given in your previous software, so OpenFatture cannot know the next one. Number such an invoice there.
- Finalizing uses your company profile as it is at that moment. If the draft shows `derivation_stale`, the finalized totals will differ from the draft's: preview it first, or finalize with `{"expected_total": "1042.00"}`: when the total derived now differs from it, nothing is numbered and the answer is `422` (`total_mismatch`, with the computed total and its breakdown).
- From then on the date is fixed: reopening the invoice later keeps it.
- In live mode the company must have activated live mode first (`403 live_mode_not_activated`).
- If many invoices of one series are finalized at once, a request may answer `503` with `Retry-After`: retry it.

`GET /v1/invoices/{id}/xml` downloads the file: the answer redirects to a download link valid for 5 minutes. A browser app cannot follow that redirect with `fetch`; it asks for `GET /v1/invoices/{id}/xml?redirect=false`, which gives the link as JSON, and then opens the link. The `OpenFatture-Artifact: canonical` header says it is the file built at finalize; the file actually sent to SdI comes with sending. In test mode the file's first Causale says it is a test document: never send it. OpenFatture keeps test-mode files for 90 days and working copies of live files for 400 days (`410 artifact_unavailable` after that). It is not a legal archive (conservazione a norma): keep your own copy.

In live mode, downloading the file counts as issuing the invoice: you could upload it to SdI yourself. So the first download is left to those who may finalize, and from then on the invoice can never be voided (`409 invoice_exported`) and its number is never given again. If SdI rejected the file you uploaded, the invoice was never issued: reopen it with `{"reason": "sdi_rejected"}`, correct it, finalize it again and upload it, preferably within five days of the rejection notice. It keeps its number and its date (`422 numbering.date_held` if you change the date). Once SdI has delivered it, only a credit note corrects it.

## Reopen and void

A finalized invoice that was not sent can be changed or withdrawn:

- `POST /v1/invoices/{id}/reopen` makes it a draft again, as a new revision, with the same number and date. Change it, then finalize it again: it keeps its number. A reopened draft cannot be deleted.
- `POST /v1/invoices/{id}/void` withdraws it and frees its number, which the next finalize takes. This works only while it holds the latest number of its series and year, so that no number is skipped; otherwise the answer is `409 void_not_highest`: reopen the invoice to correct it instead.
- A live invoice whose file was downloaded never voids, and reopens only after SdI rejected that file (see above).

## Summary

`GET /v1/invoices/summary?year=2026` counts the year's invoices by status and adds up the numbered ones, finalized and sent (a rejected one included: it keeps its number) (`document_total`, and `revenue_effect`, where a credit note counts negative). A reopened invoice counts as a draft until it is finalized again.

## Send

`POST /v1/invoices/{id}/send` hands a finalized invoice to SdI. The answer comes at once and is short: the invoice's ID, its status (`submitting`) and the new attempt (`transmission: {"number": 1, "state": "queued"}`), nothing of the invoice's content, since a key with only `invoices:send` may not read invoices. A provider worker sends the file a moment later. Read the invoice (`sdi.phase`, then the outcome), or wait for its events, to follow it. `finalize: true` finalizes a draft first; When the total is not the one you expect, `expected_total` refuses the send (`422 validation_failed`, item `total_mismatch`, with the computed breakdown when your role or key may read invoices). With `finalize: true` it is checked while finalize derives the draft as of today, so a draft whose total changed since you last saved it is refused before it gets a number.

The status then follows SdI's answer:

| Status | What happened | Issued? |
| --- | --- | --- |
| `submitting` | Queued or handed over, no answer yet (`sdi.phase`: `queued`, `in_flight`, `reconciling`). | pending |
| `submitted` | SdI received the file (it has an `sdi.sdi_id`) and has not answered yet. | pending |
| `delivered` | Receipt RC: SdI delivered it to the customer. | yes |
| `not_delivered` | Receipt MC: SdI could not deliver it and put it in the customer's reserved area of the Agenzia delle Entrate website. The invoice is issued all the same: tell your customer it is there (a private customer also gets a copy from you, by e-mail or on paper). | yes |
| `rejected` | Receipt NS: SdI rejected the file. `sdi.errors` lists SdI's codes with its own description and what to do. The invoice is not issued: send it again, with the same number and date. | no |
| `transmission_failed` | The file never reached SdI. Send it again. | no |

`fiscal_issuance` says the same in one word: `issued` after RC or MC, `pending` while waiting, `not_issued` otherwise.

- Each send is a new **attempt**, with its own file name. `GET /v1/invoices/{id}/transmissions` lists them ("attempt 2 of 2"), each with its file, its SdI identifier, its receipts and every error. A rejected invoice, or one whose transmission failed, can be sent again; one still in transmission answers `409 transmission_in_progress`, and an issued one `409 invoice_already_issued` (correct it with a credit note). An invoice that was sent is never voided (`409 invoice_sent`).
- A file is never sent twice by accident: the worker runs each attempt once, and when a provider's answer is lost OpenFatture finds out whether the file arrived instead of sending it again.
- Before any file leaves, OpenFatture reads it once more and checks that it names your company (VAT number, tax code, tax regime), the invoice's number and date, and the right mode. If anything differs, nothing is sent: the invoice is `transmission_failed` with `sdi.operator_alarm: true`, an OpenFatture operator is alerted, and it cannot be sent again or reopened until the operator decides (`409 transmission_awaiting_operator`).
- To correct a rejected invoice, or one whose transmission failed, reopen it (`POST …/reopen`): it becomes a draft with the same number and date. Change it (not its date: `422 numbering.date_held`), finalize it and send it again: the new send is the next attempt. An invoice waiting for an operator cannot be reopened.
- Live sending is not available yet: in live mode `send` answers `409 live_transmission_unavailable` (and `403 live_mode_not_activated` before activation). An agent's API key needs a person's approval to send (`403 approval_required`).

### In test mode: the sandbox

In test mode the provider is a sandbox that behaves like SdI, with real codes and receipts, and never reaches it. It checks the file as SdI does. Choose the outcome with the customer's recipient code:

| Recipient code | Outcome |
| --- | --- |
| `RC00000` | delivered |
| `MC00000` | not delivered (in the reserved area, issued) |
| `TF00000` | transmission failed |
| `SL00000` | stays `submitted` for 48 hours on the sandbox clock, then delivered: fire a notification to decide sooner |

A test helper's NS makes the sandbox forget the file, as SdI keeps no rejected file, so the resend is not a duplicate; an RC or MC over a file the sandbox rejects is ignored.

Or send with a `test_scenario`, such as `{"outcome": "NS", "errors": ["00423"]}`, optionally with a `delay` on the sandbox clock (`"PT2H"`). For an invoice that is `submitted`, `POST /v1/test_helpers/invoices/{id}/sdi_notifications` with `{"type": "RC"}`, `{"type": "MC"}` or `{"type": "NS", "errors": ["00423"]}` fires that receipt now (`202`; anything else is `409 transmission_not_open`). Test helpers answer `404` in live mode.

An issued invoice can be sent again in test mode with a `test_scenario`, to rehearse a resubmission: the sandbox remembers the invoice and rejects the copy with `00404` (duplicate), as SdI would. The invoice stays issued.
