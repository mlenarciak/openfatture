---
title: Transfer an annual register
description: Reconcile the previous writer, hold one unused series, approve the first number and recover a lost approval reply.
sidebar:
  order: 4.4
---
Use this procedure for a company moving an existing **annual** Aruba sales register to OpenFatture. A new register with no earlier writer can use [ordinary series creation](/docs/en/api/invoices/). Keep each issuer, company, data mode, series and year separate. Confirm the register and the handover date with the person responsible for the books.

:::caution[One writer]
Stop every route that assigns numbers or sends for this register, including manual buttons, scheduled work and retries. Reconcile submissions still waiting for a receipt. Keep the old receiving and status channels available. OpenFatture cannot stop an external system or establish that a source inventory is complete.
:::

## Prepare local evidence

Use an OpenFatture checkout with its Node.js 22 dependencies, the manifest described in `docs/srl-migration.md` and the unchanged original XML files named by their SHA-256 digest. Start with synthetic data in a test company. In a private directory outside the checkout, choose a **new** file for the output and restrict access.

```bash
umask 077
set -o noclobber
node --import tsx scripts/migration/prepare-openings.ts \
  /private/handover/manifest.json /private/handover/xml \
  cmp_REPLACE_ME test > /private/handover/openings-test.json
```

Only use output from a successful exit. The tool checks both complete inventories, document identities, record counts, verified original XML, final provider outcomes, unique numbers, chronological order and a gap-free run starting at 1. Reconcile monetary control totals separately. It accepts a maximum of 100 annual register candidates for the current year in Rome. It blocks continuous sequences, padded numbers, a year-like suffix and ambiguous or unsupported evidence.

For `1/01` the code is the string `01`. To include a plain sequence like `1` in the default `FV` series, explicitly append `--plain-fv`. A literal `1/FV` remains unsupported. Do not remove padding or change a source number to pass the check.

The file contains the company ID, mode, issuer digest, counts, candidate registers and hashes of the normalized manifest and report payload. Keep it private alongside the source evidence. A checksum detects accidental changes. The owner's approval is an authenticated application decision. Neither provides an independent digital signature or statutory preservation.

## Review in the workspace

Open **Transfer a register from Aruba** under the fiscal profile. Confirm the company, VAT number and mode. Choose the private JSON from the offline check (up to 64 KiB). Selection checks the summary locally. Only the explicit hold action submits the report. Choose a register, compare the last date and first number and set the earliest permitted document date. If another owner is available, you can require independent approval. This requirement survives a replacement.

After the hold, the approving owner selects the report again, checks the inventory and review digests and types the complete number, for example `213/01`. Confirm reconciliation, shutdown of the previous writer and exclusive numbering by OpenFatture. A test decision affects test data only. Review the saved decisions and download the JSON separately from the original files. Reload the decision list after a lost response. If the wrong file was chosen, clear the local selection. Correct a pending proposal with an explicit replacement, retaining the hold.

## Hold one book

All four operations require a signed-in direct company owner or administrator with explicit `OpenFatture-Company` and `OpenFatture-Mode` headers. Only an owner can approve. Do not give an integration the user's session. An API key cannot decide a handover.

1. [Submit a proposal](/docs/en/api/operations/propose-numbering-opening/) with the complete private file as `report`, the selected `code`, the first allowed document date `not_before` and `separate_reviewer`. The date must be in the same year, on or after the last assigned date. Choose `true` if a different owner will approve, for example an administrator prepares it and the owner signs off.
2. Expect `201`, `status: pending`, `next_number` and `review_sha256`. Save the ID. Repeating the exact input returns `200` and the current decision. A new series is created on hold. An existing counter must be unused and cannot be moved backwards. While held, `GET /v1/numbering_series` shows a null next number and attempts to finalize or send a draft fail with `409 numbering_review_pending`.
3. [List proposals](/docs/en/api/operations/list-numbering-openings/) and [read the decision](/docs/en/api/operations/retrieve-numbering-opening/) again. Compare company, mode, dates, number including suffix, previous counter, profile version, history root, reviewer requirement and both file digests. A proposal does not expire into automatic approval.

## Confirm the first number

After independent reconciliation, submit the [owner approval](/docs/en/api/operations/approve-numbering-opening/). Include the exact `review_sha256` and `expected_next_number`, set `register_reconciled` and `previous_writer_stopped` to `true` and name `openfatture` as `exclusive_writer`. Approval is final for this year and book. It does not activate the company, number a document or send an invoice.

- On a lost response, read the same ID. An identical approval by the same owner returns the existing decision, even after later allocations.
- On `409 numbering_opening_conflict` check for a changed profile, previous proposal, competing allocation or changed history. A fresh proposal may set `supersedes` to the pending ID. The counter stays locked throughout. A required second person cannot be removed by replacement. A used or approved counter cannot be replaced.
- On `409 numbering_history_conflict` reconcile the source files and previous writer. The check reads up to 15,000 historical entries or 32 MiB, rejects unreadable outgoing identities and checks the chosen book for conflicting numbers and dates. Exact recorded outbound identities are also checked when allocating a number and queueing a send. Imports cannot recall a job already queued.
- Check time in Europe/Rome. An old proposal cannot approve a previous year. Annual books start the following year at 1 independently. The hold covers only the selected year. Review the new year and its other writers separately before using it.

For the first authorized release compare `expected_number`, `expected_date`, `expected_total` and the reviewed draft hash. Follow the [invoice retry and receipt rules](/docs/en/api/invoices/). Keep receipt collection, preservation and the history export under separate review.
