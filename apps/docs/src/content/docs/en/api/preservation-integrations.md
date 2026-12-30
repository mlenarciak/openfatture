---
title: Connect a preservation provider via API
description: Prepare an original without sending it through SdI again, reconcile provider outcomes and verify retrieval. Includes Openapi.com and package-based examples.
sidebar:
  order: 4.96
fiscal: true
last_reviewed: 2026-12-30
sources:
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/knowledgebases2/FattElettr_UIKIT/attach/ConservaFattura/Accordo_servizio_Conservazione_2023.pdf
  - https://www.agid.gov.it/sites/agid/files/2024-06/Linee_guida_sul_documento_informatico.pdf
  - https://console.openapi.com/it/apis/sdi/documentation
  - https://www.infocert.it/pdf/conservazione/Allegato-Tecnico-LegalDoc.pdf
---

**If you use the free [Italian Revenue Agency service](/docs/en/guides/conservazione/), start on its portal.** Enrol there and check the actual SdI transit. Using the [OpenFatture journal](/docs/en/api/preservation/) requires no second deposit.

For a separate preservation provider, run the connector on your own infrastructure. The API returns a read-only decision. Our [Node.js 22+ example](/docs/examples/preservation-handoff.mjs) prepares a local file. Both the app and the example stop before contacting a provider. Neither changes routing, enrols a business or issues an invoice.

## Try it in five steps

1. In **Test**, select a company with a fictional VAT number. As owner open **Profile → Preservation journal** and record a fictional **External provider** agreement valid today for both directions. Use a sample file and an internal code such as `demo-01`.
2. [Simulate a supplier invoice](/docs/en/api/purchases/) with generated metadata. Use its `rin_…` ID. A simulated sale lacks a live transmission archive. To test the outbound path you can use a [reconciled historical fixture](/docs/en/api/history/).
3. In **Developers**, create a dedicated [company test key](/docs/en/api/keys/) with `exports:read`, `invoices:read` and `received_invoices:read`. All three are required and grant access to accounting information. Keep the key server-side. The example uses no management, invoice sending or write permissions. Use a separate credential to create test data.
4. Download [preservation-handoff.mjs](/docs/examples/preservation-handoff.mjs). Set `OF_API_KEY` from your secret manager, `OF_MODE=test`, `OF_COMPANY`, `OF_PROVIDER_REFERENCE` and `OF_AGREEMENT_SHA256`. For the last two, use the agreed internal code and the hexadecimal SHA-256 digest of the independently verified agreement. Set `SOURCE` to the file ID.
5. On a POSIX system create a private directory. Pick **one** format per original.

```sh
mkdir -m 700 handoffs
node preservation-handoff.mjs inspect "$SOURCE"
node preservation-handoff.mjs prepare "$SOURCE" generic handoffs
```

The `inspect` command shows the next action. `prepare` checks company, mode, agreement, file name, size and digest, then repeats the read before writing. It creates `handoffs/<deduplication_key>.json` with mode `0600` and refuses to overwrite a file. The result `prepared: true` with `submitted: false` means local preparation only. Protect this directory like the originals, exclude it from Git and logs and limit access and retention.

## Read the decision

[GET /v1/preservation/items/{id}/handoff](/docs/en/api/operations/retrieve-preservation-handoff/) accepts an issued invoice `inv_`, an incoming file `rin_` or a current reconciled single-document import `imp_`. Send `OpenFatture-Company`, `OpenFatture-Mode` and `OpenFatture-Version: 2026-12-01` with authentication. Agent keys are excluded.

| `next_action` | What to do |
| --- | --- |
| `review_agreement` | Ask the owner about a missing agreement or changed VAT number. |
| `check_ade` | Check the preservation result on the Agency’s portal, even if the local date falls outside coverage. |
| `manage_in_house` | Follow your documented internal process. |
| `review_coverage` | Check direction, dates, backfill and current validity of the external agreement. |
| `review_existing` | An observation exists for this file. Reconcile it even after a rejection, dispute or provider change. |
| `review_original` | Review the file manually. The confirmed transmission pair, metadata or a supported XML original may be unavailable. |
| `prepare_external` | Prepare the original for human review. Only this action includes a non-null `transfer`. |

The `coverage` field uses the document date for sales and imports and the receipt date in Rome for incoming files. Compare `date_basis` with the date your contract actually uses. A draft or unconfirmed attempt can return `409 preservation_changed`. Read the current state again before deciding. If the original is unavailable or expired, retrieve an independent copy and verify its digest.

## Retrieve the exact bytes

The connector only prepares originals with an `.xml` extension. For a signed `.xml.p7m` envelope or unsupported format, keep the container intact and agree a route with the service. Never rename it or substitute an extracted copy. If the SdI transit date differs from the document date, keep the agreement dates accurate and reconcile the difference separately.

Before sharing anything, check the seller or buyer VAT number, direction, SdI ID and original file name against independent evidence. Historical IDs can come from an importer. Routing an incoming file to a workspace alone does not establish that the current agreement covers it. Stop if anything differs.

GET `transfer.download_path` on the same API host, verifying the path and ID. The `base64` response uses `content_base64` on a received file or import file zero. For a live sale the path selects the specific transmission attempt and its `fiscal_original`. Avoid the working XML and courtesy PDF.

For `artifact_link` you receive a temporary URL. To download automatically, pin the independently verified HTTPS origin of the archive in `OF_ARCHIVE_ORIGIN`. Fetch without API credentials or redirects. Keep the URL out of logs. Alternatively supply the path to a private, previously downloaded original as the last argument to `prepare`. The example supports up to 32 MiB and preserves the exact bytes. Matching hashes do not validate formats, signatures, metadata or permission to deposit.

## Two integration patterns

### Openapi.com SDI

To prepare an import-only request, replace `generic` with `openapi-com`. The local bundle includes `request.url`, `request.content_type` and `request.body`. The [provider’s SDI documentation](https://console.openapi.com/it/apis/sdi/documentation) distinguishes these routes for files that have already passed through SdI.

| Direction | POST path | Body type |
| --- | --- | --- |
| Issued | `/customer_invoice_imports_legal_storage` | `application/json` |
| Received | `/supplier_invoice_imports_legal_storage` | `application/ld+json` |

The example uses a base64 `invoice` and the `invoice_file_name` and `sdi_id` variant without attached notifications or metadata. First check whether your agreement requires `notifications` for sales or `metadata` for purchases. Never use **issuance** routes for already submitted files. Keep provider and OpenFatture credentials separate. Verify activation, VAT number, environment, pricing and terms. A `201` and UUID identify an import. Reconcile each reference, including multiple invoice bodies, and fetch evidence independently even when you receive the `legal-storage-receipt` callback.

### Package-based providers

With `generic` the file contains `file.content_base64`, a file name and SdI ID. Build the submission package required by your contract. For example, [LegalDoc’s technical annex](https://www.infocert.it/pdf/conservazione/Allegato-Tecnico-LegalDoc.pdf#page=8) describes documents, metadata, checks and return of the index. Agree document classes, formats, channel, signatures, rejection handling, report and distribution package. The generic JSON is input for your adapter. This guide has not activated or tested a third-party service.

## Before going live

Exercise your adapter with synthetic data in the provider’s test environment where available. Agree how to check any features the provider offers only in production.

| Test | Expected outcome |
| --- | --- |
| One issued and one received invoice | Two distinct imports under the correct VAT number, with no submission to SdI. |
| Lost response or repeated event | You recover the existing reference and prevent a second deposit. |
| Rejection and correction | You retain the first outcome, track the correction and distinguish the new attempt. |
| Retrieval and end-of-contract export | You recover originals, evidence and indexes, verify signatures with the agreed tools and compare the original bytes. |

## Avoid duplicates and close the loop

- Use [events](/docs/en/api/webhooks/) such as `invoice.delivered`, `invoice.not_delivered`, `received_invoice.created` or `invoice_import.created` to schedule a check. Verify authenticity and context, then read the current resource. Event delivery can repeat.
- Compare `item_token` and the entire decision immediately before any external submission. Persist `deduplication_key` with a uniqueness constraint in your system. It remains stable for the company, mode, direction and original digest across agreements. GET reserves nothing. Cross-check SdI identifiers, existing deposits, revisions and other channels. After a timeout look up the reference with the provider before retrying.
- Authenticate the evidence, keep it and test retrieval. Only a direct owner or admin session can [record observations](/docs/en/api/preservation/). `preservation_verified` stays `false`. Reconcile with a [period close](/docs/en/api/period-exports/) and review imported history separately.
