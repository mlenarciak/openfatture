---
title: From preview to XML
description: Calculate, validate and number an invoice, simulate a notification, inspect attempts and retrieve the file.
sidebar:
  order: 4
---
Use a [test profile and customer](/docs/en/api/records/) and the [session headers](/docs/en/api/requests/). For a runnable sequence from start to finish, open the [Node.js and curl guide](/docs/en/api/quickstart/). In these paths `{id}` is the invoice ID. The printed number is a separate field.

For a company billing across several activities, [try the S.r.l. examples](/docs/en/guides/srl/). Clients with exhaustive enums should handle `TD02` and the additional response regimes `RF11` and `RF18` before enabling these flows.

For activated companies, see [live invoices and receipts via SdICoop](/docs/en/api/sdicoop/) before exporting a file.

## Recover a lost response

Before each `POST /v1/invoices`, `/v1/invoice_imports/{id}/credit_note`, `/{id}/credit_note`, `/{id}/debit_note`, `/{id}/finalize` or `/{id}/send`, generate an opaque `Idempotency-Key` (1–255 characters). Save it alongside the intended request. Clients can still omit the header. Use a separate key for each new action and a stable `client_reference_id` for the business record.

Suppose the connection drops while numbering and queuing an invoice. Run the exact request again with the **original** version. Use a test key and a draft from the same company.

```sh
# Generate once for this action and persist before calling the API.
action_id=$(node -p 'crypto.randomUUID()')
# Repeat only this curl command after a timeout.
curl -i -X POST "https://api.openfatture.com/v1/invoices/$INVOICE_ID/send" \
  -H "Authorization: Bearer $TEST_KEY" \
  -H "Idempotency-Key: $action_id" -H 'If-Match: "1"' \
  -H 'Content-Type: application/json' -d '{"finalize":true,"expected_total":"122.00"}'
```

Retry with the same API key ID or signed-in user, company, mode, invoice, action, JSON and `If-Match`. Access is checked again. For 72 hours after success, a repeat returns `Idempotent-Replayed: true` and the original HTTP status. Creation and finalization return the current document and ETag. A deleted draft returns `404`. A send returns its original queue acknowledgement, even if delivery has since finished. Read the invoice and its transmissions for current status.

- On `409 idempotency_request_in_progress`, wait for `Retry-After` and repeat unchanged. An interrupted worker holds the request for at most 60 seconds.
- On `422 idempotency_key_reused`, compare the saved body and version before doing anything else. A new key represents a new action.
- If numbering succeeded but queuing stopped, retrying can queue only the numbered version. A subsequent edit or reopening requires fresh review. On `412`, reread the document and its attempts.
- After 72 hours, or if you lost the key, check the reference, number and transmission history before deciding whether to submit anything. Keep unresolved deliveries on hold.

## One input for three checks

Replace `cus_…` with your customer ID and choose an unused external reference. An inline customer stays on the document without requiring a saved address book entry. Use decimal amounts and let the profile supply calculated items.

```json
{
  "customer": "cus_…",
  "lines": [
    {"description":"Consulenza","quantity":"1","unit_price":"1000.00"}
  ],
  "payment": {"method":"MP05"},
  "client_reference_id": "order-2"
}
```

1. [POST /v1/invoices/preview](/docs/en/api/operations/preview-invoice/) calculates without saving. Inspect `totals.document_total`, `totals.amount_payable`, `defaults_applied`, `warnings`, `delivery` and `sdi_blocked`. Stop on a block. Keep `rules_version` to identify the rules used.
2. [POST /v1/invoices/validate](/docs/en/api/operations/validate-invoice/) renders XML with a placeholder number and runs local checks. Read `valid` even on HTTP `200`. If false, inspect `errors`. With `errors_truncated` correct the first problems and run again. Also handle [HTTP errors](/docs/en/api/errors/). Neither step allocates a number.
3. [POST /v1/invoices](/docs/en/api/operations/create-invoice/) stores a draft and returns `201`. Save `id`, `version` and `ETag`. Expect `status: "draft"` and `number: null`. If the response is lost, look up `?client_reference_id=order-2` before retrying creation.

**Work backwards from a total.** Add `"target_total":"1042.00"` only to the preview of a single-line invoice. Keep `unit_price` in the input. Read the solved price from `target_total.unit_price`, copy it into the line and remove `target_total` before validation and creation. If no price yields that exact total, check the detail of `target_total_unreachable`.

## Edit and finalize

Read [GET /v1/invoices/{id}](/docs/en/api/operations/retrieve-invoice/) and send the latest `ETag` in `If-Match` for changes, including state transitions. [PATCH](/docs/en/api/operations/update-invoice/) applies only to drafts. Supplying `lines` replaces every line. If the customer or profile changes, preview again and reconfirm the total. Avoid manually duplicating automatic lines.

For [POST /v1/invoices/{id}/finalize](/docs/en/api/operations/finalize-invoice/) send, for example, `{"expected_total":"1042.00"}` only if that is the document total you have reviewed. The server recalculates, fixes the date, allocates a number and stores the canonical XML. A `422` with `total_mismatch` leaves the draft without a new number. `expected_total` guards the amount and `If-Match` guards the version. An unchanged total cannot tell you whether an address changed.

The initial series is `FV`. If the date is floating, finalization takes the current date in Italy. Review `numbering.date_order` warnings and handle `date.in_future`, `numbering.date_other_year` and `numbering.year_not_open` before continuing.

## Keep the reviewed calculation

A stamp paid by the issuer can change without changing the amount due. To protect more than the total, record the opaque `review_hash` returned by preview or the reviewed draft. Check that the stored draft still has that hash. Supply it as `expected_review_hash` on both finalization and sending, alongside `If-Match` and your expected number, date and total. Retrieve a new `ETag` after each write.

The hash covers the derived invoice, including the resolved date, series, customer snapshot, VAT, stamp, routing and reference. The mode and derivation context matter. A number is allocated separately. The XML artifact has its own SHA-256. Treat the review hash as an opaque precondition scoped to the current company. It grants no permissions.

An editor without `customers:read` can preview an existing draft using its `customer_details` as the inline `customer`. Omit `customer` from the draft PATCH to keep the link. The review hash uses the resolved buyer, so the two representations match when the data agree. A change to the buyer or delivery channel requires a fresh review.

When `derivation_stale` is true, have the drafter check and save the draft again. An issue-only reviewer can then reload and check the new version before numbering. A floating date can change overnight in Rome.

A mismatch returns `422` with `invoice.review_changed` before assigning a number or queueing a transmission. Read the invoice, check a new preview and resolve the difference with the reviewer. Automatically replacing the expected hash would remove the protection.

## Continue an existing register

For an existing annual Aruba register, prefer the [owner-reviewed handover](/docs/en/api/numbering-openings/). It keeps the counter on hold while the source evidence is checked.

First reconcile every allocated number with the previous system, including pending files, rejections and manual sends. Freeze all writers to the old register. Keep the **next unused sequence** separate from the provider’s transmission counter.

An owner, administrator or key with `company:write` opens a register once with [POST /v1/numbering_series](/docs/en/api/operations/create-numbering-series/). For example, suppose the last number was `212/01` on 3 December and the changeover takes effect the following day.

```json
{"code":"01","year":2026,"next_invoice_number":213,"last_date":"2026-12-03","not_before":"2026-12-04"}
```

Choose the current year in Rome or next year. Keep the code as text. Set `"series":"01"` on each draft in this register. The default format yields `213/01`, while `"{seq:4}/{code}"` yields `0213/01`. Each subsequent calendar year starts at 1. Continuous numbering across years needs a separate handover plan.

Read [GET /v1/numbering_series](/docs/en/api/operations/list-numbering-series/) with `invoices:read` or `invoices:write` and an optional `year`. Test and live counters are independent. Treat `next_number` as a preview. After a lost response or `409 numbering_series_exists`, compare the existing register before proceeding. Its code, format and opening terms cannot be overwritten.

### Choose who assigns the number

Each series has one `numbering_authority`, fixed across years. Existing series and every live series use `openfatture`. Use an ordinary series when OpenFatture issues the number. If your source proposes the next number, pass `expected_number`, `expected_date` and `expected_total` when finalizing and sending. For example, `{"expected_number":"213/01","expected_date":"2026-12-04","expected_total":"122.00"}` requires all three values to match. A mismatch returns `422` before assigning a new number or queueing a send. Reconcile concurrent writers before retrying.

An ERP that issues numbers itself needs a separate series. In the sandbox an owner can open one under **Profile → Test numbering series**. Choose **My ERP** and confirm the code. The equivalent session request to `POST /v1/numbering_series` uses the current Rome year and an unused code, for example `{"code":"ERP","year":2026,"next_invoice_number":1,"numbering_authority":"erp","confirm_external_writer":true}`. An administrator or key cannot make this designation. Existing registers cannot switch writer.

Read `next_number` as the number expected in the external file. An ordinary draft, finalization or OpenFatture handover cannot use that series. The [XML comparison](#compare-a-file-numbered-by-your-erp) reports the writer and binds it to the review digest. It leaves the number free. Keep the existing provider in charge of live ERP files until you have reconciled and approved a cutover.

## Simulate and observe

Call [POST /v1/invoices/{id}/send](/docs/en/api/operations/send-invoice/) with the latest version. For a finalized document use `{"test_scenario":{"outcome":"RC"}}`. To start from a draft and leave time for a manual notification use the following body with the verified total instead.

```json
{
  "finalize": true,
  "expected_total": "1042.00",
  "test_scenario": {"outcome":"RC","delay":"PT2H"}
}
```

The `200` response confirms queuing with `status: "submitting"` and `transmission.number`. Poll **GET** on the invoice with increasing intervals and a deadline. At timeout keep the ID and resume reading later. Never repeat the send to poll for status. After losing a combined finalize-and-send response, check whether numbering already occurred.

| Scenario | Expected sandbox status | Without `test_scenario` |
| --- | --- | --- |
| `RC` | `delivered` | Recipient `RC00000` |
| `MC` | `not_delivered` | Recipient `MC00000` |
| `NS` with `errors` such as `["00305"]` | `rejected` | Recipient `NS00305` for the same outcome |
| `TF` | `transmission_failed` | Recipient `TF00000` |

`delay` is an ISO 8601 duration up to `P30D` on the sandbox clock, unavailable with `TF`. Recipient `SL00000` also waits in `submitted`. With an open attempt, use [POST /v1/test_helpers/invoices/{id}/sdi_notifications](/docs/en/api/operations/fire-sdi-notification/) to trigger an early outcome. Choose `{"type":"NS","errors":["00305"]}`, `{"type":"RC"}` or `{"type":"MC"}`. After `202` reread the invoice. A positive receipt cannot override the sandbox’s own rejection. On `409 transmission_not_open` check the current status.

Read [GET /v1/invoices/{id}/transmissions](/docs/en/api/operations/list-invoice-transmissions/) to inspect individual attempts. Use `sdi.errors`, `sdi.operator_alarm` and `fiscal_issuance` to decide your next action. See [reopening, correction and voiding](/docs/en/guides/invoice-lifecycle/). These tests never contact the production SdI.

See the [simulator walkthrough](/docs/en/api/sandbox/) and [SdI rejection reference](/docs/en/reference/scarti/) to reproduce a specific rejection.

If a saved customer or profile changes while the XML is being rendered, finalization repeats the calculation and checks your approval again before consuming a number. For a reopened invoice the original series remains fixed, even with `series: null`. A different series is refused when saving. With `finalize: true`, a concurrent change after numbering can return `412`. Read the invoice before taking any further action. A number may already be assigned.

## Correct an issued invoice

For an imported sale, use [historical credit review](/docs/en/api/history/) and its dedicated draft endpoint. The original does not have an OpenFatture invoice ID.

Read the original and retain its `ETag`. Choose [credit_note](/docs/en/api/operations/create-credit-note/) to reduce the amount or [debit_note](/docs/en/api/operations/create-debit-note/) to increase it. Both routes require `invoices:write` and `invoices:send` on a company key. Use separate issue access for finalization. A rejected file (NS) needs correction on the same invoice.

For a partial credit against a sale with at least €25.00 remaining at 22%, send this body to `POST /v1/invoices/{id}/credit_note` with the original version in `If-Match`. Use a new external reference per correction.

```json
{
  "client_reference_id": "adjustment-21",
  "lines": [
    {"description":"Rettifica concordata","unit_price":"25.00","vat":{"rate":"22.00"}}
  ],
  "expected_total": "30.50"
}
```

The `201` response is a new draft. Its `origin_invoice` identifies the original. The buyer comes from the issued snapshot and the original number and date populate `related_document`. Check the date, tax treatment, any stamp decision, lines and series. Omit `lines` for a copy of the original lines. Set `series` to change registers. No payment terms, metadata or external reference are copied. The note gets its own number when finalized and follows the normal send procedure.

Keep the resolved customer tax IDs and any original NB1 declaration unchanged. When replacing `lines` on note creation, supply fresh overrides, including the RF11 stamp decision where required. A later merge patch retains saved overrides unless you update them. Confirm the new amount and who bears the stamp before finalizing. If the issuer identity or enabled activity changes, reconcile the company profile before sending. The queue checks both.

Use positive amounts. Each VAT category on a debit must have a nonnegative net base and tax. Separate any credit that reduces a different category. A credit reduces `revenue_effect` by the gross document total. At finalization the remaining gross amount, base and VAT per category are checked across registers. An open numbered credit reserves that balance until validly reopened or voided. A partial credit with different VAT or excess rounding returns `422 adjustment.credit_limit` in the error list. Debit notes do not increase that limit.

The original must have a confirmed RC or MC, a matching issuer recorded at finalization and no unresolved transmission. A draft, an exported file alone or an invoice from a previous provider cannot qualify through this action. On `409 invoice_not_adjustable`, reconcile the evidence. Never reissue a historical sale just to obtain an ID.

## Download a PDF

Use [GET /v1/invoices/{id}/pdf](/docs/en/api/operations/retrieve-invoice-pdf/) for a numbered document, including one awaiting a receipt. The courtesy copy shows the original parties and SdI status at download time. The XML remains the fiscal original. For a saved draft use [GET /v1/invoices/{id}/proforma.pdf](/docs/en/api/operations/retrieve-invoice-proforma/). The pro forma omits the number even on a reopened draft.

Both reads require `invoices:read`. Neither assigns a number, marks XML as exported, contacts the customer or submits anything to SdI. Test PDFs have a TEST label on every page. Set `Accept-Language: en` for English and `If-Match: "2"` to require version 2.

1. Request `?redirect=false` with normal API headers. Hosted storage returns `application/json` and an `artifact_link` with artifact `pdf` or `proforma`. A local instance without object storage returns `application/pdf` directly.
2. Fetch `url` promptly with a new GET without credentials, cookies or OpenFatture headers. Keep this private five-minute link out of logs. Without `redirect=false`, hosted storage returns the link in the `Location` header of a `302`.
3. Save the bytes using `file_name` and check `sha256` when you receive a link. Request a fresh PDF to capture a later status.

The `readArtifact` helper below also handles PDFs. In a browser open the link in a separate navigation. On `412`, reread the invoice. For `422` with `draft_stale`, review and save the draft again. Voided documents have no PDF. If the original XML is unavailable after the working copy expires, the service returns `410 artifact_unavailable`.

## Download the XML file

Request [GET /v1/invoices/{id}/xml?redirect=false](/docs/en/api/operations/retrieve-invoice-xml/) with normal API headers. `OpenFatture-Artifact: canonical` identifies the file rendered at finalization. Check the content type before choosing how to read it.

<a href="/docs/examples/http.mjs" download="http.mjs">Download the JavaScript helpers</a> and pass a response from your trusted instance to `readArtifact`.

```js
async function readArtifact(response) {
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    const link = await response.json();
    const url = new URL(link.url);
    if (link.object !== 'artifact_link' || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Unexpected artifact link');
    }
    return { url: link.url, expiresAt: link.expires_at };
  }
  if (type === 'application/pdf' || type === 'application/xml' || type === 'text/xml') {
    return { file: await response.blob() };
  }
  throw new Error('Unexpected content type');
}
```

- **Locally** the response contains the XML file directly, even with `redirect=false`. Save the blob. Look for `DOCUMENTO DI PROVA` in the file.
- **With object storage** the response is a JSON `ArtifactLink`. Open the temporary URL returned by the trusted API in a separate navigation without forwarding tokens or headers. The link expires in five minutes. Keep it out of logs. Omitting `redirect=false` gives a `302` redirect on the hosted setup.
- XML downloads are unavailable for drafts and voided invoices. An expired copy may return `410 artifact_unavailable`. The service does not provide legal archiving. The first XML download of a live document binds the number. Keep this exercise in test mode.

## Check a standalone file

[POST /v1/fatturapa/validate](/docs/en/api/operations/validate-fatturapa/) accepts JSON with `xml` for UTF-8 text or `xml_base64` for the original bytes. Include `file_name` to check naming. The file limit is 5 MiB and the body limit is 5,767,168 bytes. Base64 takes extra space. ZIP and P7M containers are unsupported. [POST /v1/fatturapa/render](/docs/en/api/operations/render-fatturapa/) needs `issuer` and `invoice` and produces a test file. Both operations require credentials without a company selection. Neither stores an invoice or allocates a number.

The validator reports `format: "FPA12"` for XML addressed to a public administration. Check that clients accept that response value. `FPR12` and `FPA12` share the ordinary schema. Rendering produces test `FPR12` files. XML validation does not check the signature or transmit the invoice.

For the [January 2027 change](/docs/en/api/sdicoop/), use `schemas[]` to identify the actual checks for each file. The `xsd_version` field always describes the ordinary schema. For `FSM10` the simplified schema changes from 1.0.2 to 1.0.3. For `00200`, `source_url` links to the schema that rejected the file. Content checks use the rules for the earliest possible reception date.

On [GET /v1/meta/codes/{list}](/docs/en/api/operations/retrieve-code-list/), start with `xsd_documentation` and apply the last `xsd_updates` entry whose `effective_from` is on or before reception. Check `available_from` and `restricted_to` separately before choosing a code.

## Compare the list and summary

[GET /v1/invoices](/docs/en/api/operations/list-invoices/) lists documents without lines. Use `status`, `type`, `series`, `customer` and inclusive dates `date_from` and `date_to`. Looking up `client_reference_id` excludes `customer` and `cursor`.

[GET /v1/invoices/summary?year=2026](/docs/en/api/operations/summarize-invoices/) shows `by_status`, `document_total` and `revenue_effect`. The latter accounts for the sign of credit notes. Totals include numbered invoices even after rejection or a failed attempt and exclude drafts and voided documents. They do not measure receipts. When `complete` is false, the time or page limit was reached and totals cover only the most recent records. For full reconciliation follow every page and allow for index lag.

## Compare a file numbered by your ERP

In **Invoices → Compare XML**, select a file and an optional series. **Check file** uploads it for one comparison. No original, number or transmission is created. The [preview operation](/docs/en/api/operations/preview-invoice-submission/) requires both `invoices:read` and `invoice_submissions:read`. A session must select the correct business and mode. Never upload real customer files to a test account.

Use unsigned domestic FPR12, one TD01 body in EUR. Supply exactly one of `xml` (UTF-8) and `xml_base64` (original bytes, standard base64 with padding and no newlines). The complete JSON limit is 5.5 MiB. Keep files within 4 MiB. For the [local pilot](/docs/en/api/quickstart/), set `COMPANY_ID` and use a fictional XML with its independent register data. An unverified filing should produce `filing_unverified` on both calls.

```js
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const xml = await readFile('./invoice.xml')
const url = 'http://127.0.0.1:3001/v1/invoice_submissions/preview'
async function compare(expected) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer demo', 'OpenFatture-Mode': 'test',
      'OpenFatture-Company': process.env.COMPANY_ID,
      'OpenFatture-Version': '2026-12-01', 'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      xml_base64: xml.toString('base64'), series: 'FV',
      filing_status: 'unverified', expected,
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}
const snapshot = {
  source_sha256: createHash('sha256').update(xml).digest('hex'),
  number: '1', date: '2026-12-01', document_total: '1878.80',
}
const first = await compare(snapshot)
const again = await compare({ ...snapshot, review_sha256: first.review_sha256 })
console.log(again.matches, again.findings, again.issue_codes)
```

- HTTP 200 means a report is available. `valid` describes the validator. `matches` requires a clean comparison as well. Inspect `findings` and `issue_codes`. The source remains unchanged. `number_reserved` and `dispatch_allowed` are always false.
- Check `number_taken`, `number_mismatch`, `year_not_open`, `series_not_found` and `date_rollback` against the authoritative register. Preserve padding in `number`. Check the supplier, regime, buyer, summary and document total. `expected.buyer_vat_number` can pin the customer. An unsupported issuer role, foreign customer, signature, archive, multiple bodies or a manual totals check needs separate review.
- Keep both SHA-256 values with your private ERP review. `source_changed` detects different bytes. `review_changed` can also follow a profile, date, schema, filing declaration or register change. Repeat with fresh data. Concurrent writers can still take the number.
- Verify previous filing with the original provider. Set `submitted` for a prior send. Use `not_submitted` only after ruling it out. A clean comparison gives no permission to send. Keep one numbering authority during migration. Do not recreate an already issued document.

Before choosing a route, [check document type, regime, role and environment](/docs/en/api/invoice-support/).

## Rehearse a numbered ERP file

Use a **test** company, a dedicated `erp` series and a synthetic single-body Italian TD01 in EUR with a domestic VAT-registered buyer. Put `DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI` in the first `Causale`. Never transmit this file. The exercise writes to the sandbox register only. No invoice, payment, posting, dispatch job or actual SdI receipt is created.

1. Compare the original with `POST /v1/invoice_submissions/preview`. Supply the series and original XML, plus `filing_status` set to `not_submitted` only after independently ruling out any actual filing. Check `matches`, `test_marker` and `numbering_authority`.
2. Use [the rehearsal operation](/docs/en/api/operations/simulate-invoice-submission/) with the same bytes and declaration, one stable `client_reference_id` and an `outcome` of `RC`, `MC` or `NS`. In `expected` include the two SHA-256 values from the comparison, the exact number and date, the gross total and the buyer's VAT number from your ERP. A session must have all the required permissions. Use an explicit non-agent test company key with `invoices:read` and `invoice_submissions:read` for reading, plus `invoices:issue` to rehearse.
3. Save the `ers_` ID. On a lost response, repeat the **same request as the same actor**. A committed request returns `200` and the original outcome. A new attempt returns `201`. Two callers cannot take the same number. On `409` check for intervening history, profile, day or register changes.
4. To correct a simulated `NS`, change the XML and repeat both calls with `corrects` set to the last rejected attempt ID. Keep the company, supplier, buyer, date, number and reference. One successor can hold that number, even after later invoices. `RC` and `MC` are terminal in this exercise.

[Find all attempts](/docs/en/api/operations/list-invoice-submission-simulations/) by opaque reference or series. Follow `next_cursor` through empty pages. [Read one](/docs/en/api/operations/retrieve-invoice-submission-simulation/) and [download the file](/docs/en/api/operations/download-invoice-submission-simulation/). Base64-decode `content_base64`, check `bytes` and compare the SHA-256 with both `source_sha256` and `simulated_file_sha256`. The file remains byte-identical. The two views share one stored copy. Test working copies expire after 90 days. Keep an independent original. Missing evidence returns `410`.

### Work from the browser

In **Invoices → Compare XML**, select a synthetic file and its ERP series. Check prior filing and run the comparison. With issue access you can rehearse a matching marked document. Enter the exact number and total from your ERP, plus a stable reference without customer details. Review the date and buyer before recording an outcome.

Use **ERP test history** to retrieve an earlier file without uploading it again. The browser verifies the attempt and XML before download. To correct the latest rejected attempt, choose **Correct test file** and compare the replacement. The series and reference stay fixed. Production comparisons never display rehearsal controls.

### Run the Node example

[Download erp-submission.mjs](/docs/examples/erp-submission.mjs) and run it with Node 22 or later. No packages are needed. Set `OF_ORIGIN` to the API origin, `OF_COMPANY` to the test company ID and `OF_API_KEY` through your local secret manager. The script accepts the hosted origin and HTTP on `127.0.0.1`. Put the independently checked terms in a private `review.json` file. Replace the company ID and example values with the synthetic case you created.

```json
{
  "company": "cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD",
  "synthetic": true,
  "not_submitted": true,
  "series": "ERP",
  "client_reference_id": "sample-7",
  "number": "7/ERP",
  "date": "2026-12-01",
  "buyer_vat_number": "73635221994",
  "document_total": "1878.80",
  "outcome": "NS"
}
```

```sh
node erp-submission.mjs compare invoice.xml review.json
# Review the result, then use its confirmation value.
node erp-submission.mjs rehearse invoice.xml review.json "$CONFIRMATION"
```

The local confirmation binds the file, business, review and chosen scenario. On success the client retrieves and compares the stored bytes. Keep the same confirmation for a retry. To exercise a correction add `corrects` to the JSON, update the file and requested outcome, and obtain a fresh confirmation.
