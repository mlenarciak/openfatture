---
title: Bring over invoice history
description: Keep historical sales and purchases separate from issuance, restore a missing original and verify an export independently.
sidebar:
  order: 4.5
---
Keep access to your previous provider until the business and accountant have checked a closed month against the register, provider export and independent receipt log. Include every attempt, credit, rejected file, attachment, signed envelope, notice and associated metadata file. Preserve those originals separately.

**Invoices → History** shows historical records, including earlier revisions. A single XML, with an optional notice or metadata file, can be stored under **Import from Aruba**. For a single completed sale, select the RC or MC result in **Register comparison**. Enter the number, date, total and SdI identifier from your separate records and upload both original files with their original names. Choosing files alone can leave a missing register comparison or attempt. Use the API bundle below for batches, multiple attempts and revisions.

Import alone never creates an invoice to send, a number, a payable, a verified SdI outcome or a credit entitlement. Copies in the workspace are temporary, up to 90 days in test and 400 in production from object creation. A later reference does not extend the lifetime of a shared copy. Journal metadata survives file expiry. Arrange statutory preservation separately.

## Choose access

Owners and administrators can import. Accountants can inspect files and export. A company [operational key](/docs/en/api/keys/) needs `exports:read` to read **both sales and purchases** with their files. Add `invoice_imports:write` for imports. Keep these grants restricted. Account, management, agent and legacy unrestricted keys cannot use this workflow.

## Prepare one bundle per provider record

In test use synthetic files and the VAT number of the test company. For example, save this as `prepare.mjs`, set `SAMPLE_VAT` to the supplier VAT number and adapt the values to an independently checked sample. The generated digest proves which bytes you copied. Compare it with your independent source before import.

```js
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const xml = await readFile('./sale.xml')
const sha256 = createHash('sha256').update(xml).digest('hex')
const notice = await readFile('./notice.xml')
const row = {
  source: 'aruba', reference: 'sale:1', direction: 'outbound',
  company_vat_number: process.env.SAMPLE_VAT, sdi_id: '18200',
  file_name: 'sale.xml', content_base64: xml.toString('base64'), sha256,
  attempts: [{
    reference: 'a1', sdi_id: '18200', file_sha256: sha256, status: 'delivered'
  }],
  evidence: [{
    kind: 'notice', attempt: 'a1', file_name: 'notice.xml',
    content_base64: notice.toString('base64')
  }],
  expected: [{
    body_index: 1, number: 'FV-12/2026', date: '2026-12-01',
    document_total: '1878.80', currency: 'EUR', document_type: 'TD01'
  }]
}
console.log(JSON.stringify(row))
```

- Use a permanent `reference` within the source and direction. Keep the exact printed number, including zeros and slashes, in `expected` for each body starting at 1. Amounts are decimal strings.
- Send exact bytes in standard base64 with padding and no line breaks. The combined decoded limit is 4 MiB, the JSON limit 5.5 MiB. Keep up to 16 attempts and 15 supporting files. Larger bundles stay in your separate archive for manual review.
- Use `inbound` for purchases with the company's buyer VAT and `metadata` evidence. For sales list attempts oldest first. Link each notice by attempt reference. Keep earlier XML as `attempt_original` with its own digest. Provider declarations remain unverified even if there are no findings.
- P7M and ZIP remain intact. Check ownership before setting `allow_unreadable: true`. You can add one `extracted_xml` for inspection of a container. Its relationship to the original remains unverified. A readable VAT mismatch is refused. XML checks use the current validator and do not determine historical acceptance.
- Review `findings` and `issue_codes`. A repeated supplier number, an unresolved total, a rejected attempt or a credit deserves an independent check. Keep credits separate. Never infer a credit balance from an import.

## Run a batch and verify the archive

Download the [standalone Node.js client](/docs/examples/history.mjs). Use Node.js 22 or newer and a private directory. Supply `OF_API_KEY` from a secret manager, `OF_COMPANY` as the company ID, `OF_MODE=test` and `OF_ORIGIN` as your loopback test server origin such as `http://127.0.0.1:3001`. The hosted origin is `https://api.openfatture.com`. The client checks the key owner and mode before transferring any document.

Run the first three commands. Save the printed `pinned_root` in a separate trusted location. Set `PINNED_ROOT` from that independent value and run the fourth command on a restored copy, offline without credentials.

```sh
umask 077
node prepare.mjs > sales.ndjson
node history.mjs import sales.ndjson
node history.mjs export ./handover-01
node history.mjs verify ./handover-01 "$PINNED_ROOT"
```

`import` reads one complete JSON object per line. [POST /v1/invoice_imports](/docs/en/api/operations/create-invoice-import/) returns 201 for a new immutable entry or 200 for an identical repeat. If interrupted, repeat the input. A conflict returns 409. Investigate it before continuing. To append evidence, supply `revises` with the latest import ID, the same source, reference, direction and original, and retain previous files and attempt references in order. Only the latest revision contributes to the report.

[POST /v1/exports](/docs/en/api/operations/create-history-export/) with `{"kind":"invoice_imports"}` freezes the last sequence and root digest. [Read pages](/docs/en/api/operations/retrieve-history-export/) using `next_after` as `after`. `unavailable` reflects current working copies. [File index 0](/docs/en/api/operations/retrieve-invoice-import-file/) is the original. The web download contains the checkpoint and manifest pages only. The client saves the journal and exact bytes in a fresh directory, names files by SHA-256 and fails if a file is missing or damaged.

Verify the chain from 64 zeros through `previous_sha256`. For each record omit `record_sha256` and hash UTF-8 compact JSON with recursively sorted keys and unchanged array order. Compare the final digest with the independent root. Report totals are unnetted source amounts in cents for EUR, split by direction, month, document type and currency. Check missing fields, unresolved records, duplicates and gaps against external controls. This only proves the imported set. If a working copy expired, repeat its exact original bundle and export again to a new directory.

## Reconcile a closed month offline

Use the same client on a restored archive. Run it without credentials. Keep the two control files independent of the downloaded journal. Generating them from the journal would conceal omissions.

1. Prepare `provider.ndjson` from the old provider’s originals, notices and transmission log. Use the import format above, including the original SHA-256, with one complete **latest** bundle per source, direction and reference. Keep every attempt and supporting file in its original order, including rejections. Carry over the exact `expected` rows and any `revises` pointer from the import log. Remove duplicate retries of the same bundle.
2. Take `register.ndjson` from the signed-off books. Start with one header for a single company, mode, provider and nonempty period within one calendar year. Use the inclusive document months. Count each referenced file, including the original and repeated copies, before deduplication. Use independent totals for records, files, attempts and bodies.
3. Add a row per in-period body. Keep its original 1-based position even if another body falls outside the period. Include the whole provider bundle once if any body qualifies. `supplier_id` and `buyer_id` use `VAT:IT:01234567897` with the actual country and number, or `CF:` followed by the tax code if there is no VAT ID. Enter exact two-decimal strings in the document currency. Adapt these synthetic values to your controls.

```text
{"object":"history_register.v1","company":"cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB","livemode":false,"company_vat_number":"01234567897","source":"aruba","from_month":"2026-12","through_month":"2026-12","records":1,"bodies":1,"attempts":1,"files":2}
{"direction":"outbound","reference":"sale:1","body_index":1,"date":"2026-12-01","number":"FV-12/2026","supplier_id":"VAT:IT:01234567897","buyer_id":"VAT:IT:73635221994","document_type":"TD01","currency":"EUR","document_total":"1878.80","taxable":"1540.00","tax":"338.80"}
```

```sh
node history.mjs reconcile ./handover-01 "$PINNED_ROOT" provider.ndjson register.ndjson
```

The command verifies the **entire** chain and all stored bytes first. It compares current evidence and register entries one by one. Totals are grouped by direction, month, type and currency in minor units. A credit stays separate from a sale. `matched` counts matching bundles, file sets, attempt lists and bodies. Review `status` even when all counts match.

| Exit | Decision |
| --- | --- |
| `0` | `matched` with no findings. Keep the report, original controls and independently held root together for the accountant. |
| `2` | `needs_review`. Investigate each line or journal sequence. The first 50 issues are listed. `omitted` counts the rest. Missing dates, an earlier rejection, multiple bodies and credits can require review even with identical bytes. |
| `1` | Invalid input, broken archive, wrong checkpoint or read failure. Restore or correct the source and rerun. |

Protect the report as accounting data. `provider_sha256` and `register_sha256` cover each input as UTF-8 lines with one LF after each line. Keep the source files separately to reproduce them. The comparison cannot verify acceptance by SdI, authorize dispatch or a credit, or establish statutory preservation. Keep provider access until the business and accountant resolve open items.

## Review a credit against an earlier sale

Keep the complete register, every original, the receipts and your independent reconciliation privately. Check the right to make the correction and its timing with your accountant. See the [Agenzia guide for TD04](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=8) for the reference to the original document.

1. Import a single unsigned domestic FPR12 TD01 in EUR with an Italian business customer, the current RF01 supplier, a matching register row and one completed attempt. For each file use the exact original filename, SHA-256, SdI identifier and original RC or MC notice linked by `attempt`. Compare the receipt with the provider or portal and check its authenticity independently. OpenFatture checks schema, receipt type, filename, identifier and digest. An uploaded file can be fabricated. `external_evidence_verified` always stays false.
2. Import all earlier TD04s, each with a single reference to the original number and date and the same buyer. The [basis](/docs/en/api/operations/retrieve-historical-credit-basis/) requires both `exports:read` and `invoices:read`. It checks all current imports, earlier allocations and up to eight related credit files. Net and VAT at 4%, 5%, 10% and 22% are capped separately. Immediate VAT only. Special treatments, adjustments, withheld amounts, ambiguous links, duplicate sales or incomplete evidence require separate review. Each journal scan stops at 15,000 records or 32 MiB. A missing working copy returns 410. Reimport the identical bundle to restore it.
3. Stop the old writer. Compare the complete credit register against `prior_credits` in journal order, including when empty. An earlier €122 credit at 22% uses €100 of net and €22 of VAT. The remaining balance after imports is in `available_after_imports`. A blocked review shows `blocked_by` and, when available, `related_import`. Resolve it before continuing.
4. With a direct owner session and explicit `OpenFatture-Company` and `OpenFatture-Mode` headers, [record the decision](/docs/en/api/operations/record-historical-credit-review/). Send the current `review_token` and `original_sha256`, the digest `evidence_sha256` of your separate reconciliation, the ordered `expected_prior_credits` array of import IDs, `action: "approve"` and all three confirmations. A new import or profile change invalidates the decision. On 409, review again. An exact retry returns the prior record even after withdrawal. Always read the current basis to check the effective status.

To withdraw, send `action: "withdraw"` and the latest approval’s `record_sha256` to the same endpoint under the original approval’s import ID. [All decisions](/docs/en/api/operations/list-historical-credit-reviews/) follow the same bytes across revisions. An approval alone never assigns a number, creates a draft or sends a file. The import itself still has `credit_allowed: false`.

### Review in the workspace

In an S.r.l. test workspace, import the sale and its earlier credit notes. Open **Review a credit note** on the sale. Expand each original and receipt and compare the SHA-256 values with your files. The owner selects separate evidence of the full register check. Only its digest leaves the browser. Confirm each statement only after the actual checks, including that the old system has stopped issuing for this register.

The owner or an administrator can then choose **Prepare a credit note**. Check the buyer, enter a fresh address and delivery route, and specify a reason, date and positive net amount per rate. Check the total with VAT. Creating a draft leaves the amount available. Numbering reserves it. Follow the links in both directions. If the reply is lost, check **Linked notes in OpenFatture** before trying again. An owner can withdraw approval, including after file expiry. Withdrawing a review cannot recall a previous export or send.

## Draft the correction

Read the latest basis again. Continue only at `status: "approved"`. Check `available_for_new_notes` and the existing `notes`. The [historical credit request](/docs/en/api/operations/create-historical-credit-note/) uses `POST /v1/invoice_imports/{id}/credit_note`. Use an owner or admin session, or a company operational key with `exports:read`, `invoices:write` and `invoices:send`. Invoice write includes invoice read. Reuse an `Idempotency-Key` for a retry of the same request.

For a matching **test** sale replace `REVIEW_DIGEST` with `latest.record_sha256`. Enter the original buyer including the tax code if present. Independently confirm the current address, routing, reason, date and amounts. Use positive lines with explicit rates. This workflow excludes discounts, withholdings, special VAT treatments and payment schedules.

```json
{
  "review_sha256": "REVIEW_DIGEST",
  "date": "2026-12-07",
  "customer": {
    "type": "it_business",
    "vat_number": "73635221994",
    "name": "Cliente Sandbox SRL",
    "address": {
      "street": "Via di Prova", "street_number": "7",
      "city": "Milano", "postal_code": "20121", "province": "MI"
    },
    "delivery": { "recipient_code": "SBX0000" }
  },
  "lines": [
    { "description": "Storno parziale", "unit_price": "100.00", "vat": { "rate": "22.00" } }
  ],
  "expected_total": "122.00",
  "buyer_and_reason_checked": true
}
```

The returned draft includes `origin_import` and `related_document`. The original XML, receipt and import stay unchanged. Only [finalization](/docs/en/api/invoices/) reserves a balance alongside the number. Concurrent notes in different registers use the same balance. At most 64 linked notes including drafts and voids are supported per original. An unnumbered draft can be deleted. A rejection holds the amount until a permitted reopen. Recheck the remaining amounts after a reopen, void, import or correction.

A withdrawal or changed history blocks further numbering, queueing and the first manual live export of an unsent file. First reconcile again. An earlier queued action or download cannot be recalled here. The original approval digest on a draft stays fixed even if the owner renews approval for the same bytes. Each subsequent approval check uses the current decision. The period export retains the link as `origin_import` and lists the credit under `unallocated_credit` for reconciliation with the external receivable. It creates no cash entry.
