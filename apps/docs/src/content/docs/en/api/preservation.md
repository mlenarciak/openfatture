---
title: Review preservation evidence
description: Record an agreement and provider outcomes for individual invoice originals, verify a recovered file and export the journal.
sidebar:
  order: 4.95
fiscal: true
last_reviewed: 2026-12-30
sources:
  - https://agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025
  - https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/ManualeConservazionev2.2.pdf
---

Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.

For an external provider, [Connect a preservation provider via API](/docs/en/api/preservation-integrations/) explains how to prepare originals with a read-only key.

:::caution[Keep custody with the responsible business]
OpenFatture records your observations. It does **not** enroll you in a preservation service, deposit documents, authenticate a provider signature, verify legal compliance or store the provider’s package. Every response includes `preservation_verified: false` on evidence objects. Keep the agreement, files and reports independently. An SdI delivery receipt answers a different question.
:::

Agree on responsibilities, formats, scope, backfill, costs, delivery of export packages and exit terms with the person responsible for preservation and the service provider. See the [AgID guidelines, chapter 4](https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf#page=31) on packages, checks and reports. When using the Agenzia service, verify the current agreement and the [service manual](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/ManualeConservazionev2.2.pdf) for that VAT number.

## Check files in the workspace

Open **Profile → Preservation journal** or **Open items → Preservation journal**. The owner can record the agreement. Open **Preservation evidence** on a confirmed issued invoice, in a supplier invoice review or beside a reconciled import. Check the VAT number and environment. Select a file up to 32 MiB to compute its digest locally. For a retrieval, select the distribution package and the extracted original. Confirmation requires an exact match.

Accountants can review the journal and export the same format as the tool below. **Verify and export JSON** checks the sequence and digests and stops if the journal changes while downloading. For journals over 24 MiB use the tool or the API.

## Declare coverage

Read the [current policy and journal head](/docs/en/api/operations/retrieve-preservation/). An owner can [record an agreement](/docs/en/api/operations/record-preservation-policy/) in a direct session. Include `OpenFatture-Company` and `OpenFatture-Mode`. Check the company, mode and issuer first. Use an opaque local reference and the SHA-256 digest of the agreement you keep privately. Never send provider passwords, original evidence files or personal names in references.

Choose `agenzia_entrate`, `external` or `in_house`. Specify issued, received or both, the inclusive first date and optionally the last date. If earlier documents are covered, supply an explicit `backfill_from` before the start. Otherwise use `null`. A declaration covers a date range for review. It does not show that the provider accepted every file. One declaration is current per company and mode. A replacement keeps all earlier versions. If you have different providers per direction, check each agreement separately before replacing the current declaration.

For AdE record the two confirmed dates separately. For example, for enrolment on 31 December 2026 with recovery from 1 July 2026 use `coverage_from: "2027-01-01"` and `backfill_from: "2026-07-01"`. Recovery includes SdI transit through 31 December inclusive. Without backfill use `backfill_from: null`. The browser calculation is optional. The enrolment date is not an API field. The journal never submits a request to the Agency.

## Follow one original

[Read the original](/docs/en/api/operations/retrieve-preservation-item/) with the `inv_`, `rin_` or `imp_` ID. The API uses the last confirmed sent file for an issued sale or adjustment, the incoming original before any bookkeeping decision, or the latest reconciled single-document import. It excludes drafts, disputed transmissions, originals transformed by provider signing and unresolved imports. Coverage uses the document date for issued files and imports and the receipt date in Rome for incoming files. Confirm the basis with your provider. Metadata, attachments and notifications need their own checks under the agreement.

A direct owner or administrator can [record an observation](/docs/en/api/operations/record-preservation-observation/). Copy `item_token` and `original_sha256` from the reviewed file. Use the actual observation date, a stable opaque deposit reference and the digest of each new piece of evidence. Set `evidence_reviewed` only after independent review. The operation never initiates a deposit or retrieval.

| Observation | Evidence and next decision |
| --- | --- |
| `submitted` | Submission proof from the service. Check the provider outcome separately. |
| `rejected` | Rejection evidence. Resolve it outside OpenFatture and use a new deposit reference. |
| `receipt` | The external deposit report. It may be the first observation for an automatic service. Verify its scope and authenticity independently. |
| `retrieval_failed` | A failed retrieval. Record the evidence and follow up with the original provider. |
| `retrieved` | Use the digest of the distribution package and `retrieved_original_sha256` of the exact extracted file. This second digest must match the workspace original. Use `null` at every other step. |
| `disputed` | Record an issue with earlier evidence. Reconcile with the provider before a new observation. |

### First Agency retrieval outcome

For an original without observations, a started `agenzia_entrate` agreement and `included` or `backfill` coverage, check `allowed_actions`. You can start with `retrieved` or `retrieval_failed`. This journal path does not require a separate deposit report. Keep all available evidence.

- Set `deposit_reference` to a stable internal case code without personal details. Use the actual check date in `observed_on`, on or after the later of `coverage_from` and `source_date`. This also applies to historical coverage.
- For `retrieved` put the verified distribution package digest in `evidence_sha256` and compare the extracted original. For `retrieval_failed` use the Agency error notice digest and set `retrieved_original_sha256` to `null`. A pending request is still in progress.
- The evidence must differ from the agreement and original. Never substitute an SdI receipt. After a failure keep the case code for a subsequent retrieval. If you have already recorded an outcome, follow the actions returned for that item.

External and in-house processes still begin with `submitted` or `receipt`. Use the [updated example](/docs/examples/preservation.mjs) to check recent exports with Agency results.

### Rereading after a conflict

Repeating an identical request as the same operator returns the stored record. After `409 preservation_changed`, read the original and coverage again. A continuing deposit retains its initial agreement even if the current provider changes. Both modes are separate. Use synthetic proof in test.

## Export and verify

An owner, administrator, accountant or scoped non-agent company key can read the [journal](/docs/en/api/operations/list-preservation-records/). Keys need `exports:read`, `invoices:read` and `received_invoices:read`. They cannot change evidence. Save the head sequence and `root_sha256` separately in a trusted location. Follow the newest-first cursor until exhausted. Recheck the head after export.

Download [preservation.mjs](/docs/examples/preservation.mjs) for Node.js 22 or newer. In a private directory set `OF_API_KEY` from a secret manager, `OF_COMPANY` and `OF_MODE`. Only `export` uses the network. The file is created exclusively, with a 64 MiB tool limit. For larger journals use the paginated API directly.

```sh
node preservation.mjs export journal.json
node preservation.mjs verify journal.json "$JOURNAL_ROOT"
node preservation.mjs verify journal.json "$JOURNAL_ROOT" ./proof
node preservation.mjs reconcile journal.json "$JOURNAL_ROOT" report.json "$REPORT_SHA256"
```

For the optional local check use a private directory (mode 0700). Put each original agreement, deposit proof, report, failure record and distribution package there as `<sha256>.bin`. For each retrieved original add `<journal-sequence>.original`, for example `7.original`. Keep the source files unmodified. Use the provider’s approved tools for validation and extraction. A digest match checks bytes only.

The last command checks a [monthly export](/docs/en/api/period-exports/) and counts issued and received originals through its cutoff using the latest journal. It identifies missing observations, submissions awaiting evidence, reviews, deposit reports and retrievals. [Imported history](/docs/en/api/history/) remains a separate inventory. Reconcile any missing, unsupported or disputed files and test an independent retrieval before retiring a channel or changing providers.
