---
title: Review supplier invoices
description: Simulate an incoming file and turn a checked document into a purchase, keeping every decision and the original evidence.
sidebar:
  order: 4.7
---
A received file (`rin_…`) can contain several invoices. Check each body separately. Approval creates one internal purchase (`pur_…`) for a single body. Every decision leaves delivery to SdI unchanged, even if you exclude a document. No money moves and no posting is sent to your accounting system.

## Try a €122 supplier invoice

In test, select a company with a VAT number. Open the received invoices screen and choose **Try a sample invoice**. The example uses that test VAT number with fictitious contact details. Check the original and the metadata, hold the invoice for a query, reopen it and confirm the amount. Readers, including accountants, can inspect these decisions.

For the API use a company test key with `received_invoices:read` and `received_invoices:review`. Keep it server-side in `OF_TEST_KEY`. The following Node.js 22 example approves **only** the built-in sample, in a fresh test workspace. A second run finds the same file and stops at the eligibility check.

```js
const key = process.env.OF_TEST_KEY
if (!key?.startsWith('of_test_')) throw Error('OF_TEST_KEY')
async function api(path, body) {
  const response = await fetch('https://api.openfatture.com/v1/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + key, 'OpenFatture-Mode': 'test',
      'OpenFatture-Version': '2026-12-01',
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: JSON.stringify(body)
  })
  if (!response.ok) throw Error(String(response.status))
  return response.json()
}
const file = await api('test_helpers/received_invoices', {
  sdi_id: '18200', file_name: 'example.xml', sample: 'domestic'
})
const path = 'received_invoices/' + file.id
const review = await api(path)
const [body] = review.documents
if (review.livemode !== false || review.source !== 'simulation' ||
    review.sha256 !== file.sha256 || review.documents.length !== 1 ||
    !body.eligible || body.payable !== '122.00') throw Error('Check document')
const decision = await api(path + '/reviews', {
  action: 'approve', body_index: 1, sha256: review.sha256,
  version: body.version, expected_amount: '122.00'
})
console.log(decision.purchase, decision.sdi_changed)
```

Use [the simulator](/docs/en/api/operations/simulate-received-invoice/) with a fresh `sdi_id` for each new file. Replace `sample` with `content_base64` to supply synthetic bytes up to 4 MiB. Choose `metadata` equal to `generate`, `missing` or `wrong_hash`. An exact replay returns 200 with the existing file. Altered evidence for an existing delivery conflicts. List files at `GET /v1/test_helpers/received_invoices`. Both helper operations return 404 in production.

## Find and classify a purchase in the workspace

1. In **Supplier invoices**, choose **Search purchases**. Enter a supplier name, VAT number or full document number. Use **Dates, evidence and source** for an inclusive document date range, a missing metadata reference, or the exact SdI number, file ID, purchase ID or SHA-256.
2. Continue through the pages, including empty ones. Counts cover each page before the document filters. For incomplete results, clear the document filters or opt in to inspecting up to two older originals per page.
3. Choose **Review this file**, open the evidence and check the amount for the relevant body. After approval, open **Cost category**. A reviewer can assign a category, correct it with a reason or reopen the category for missing evidence. A reader can inspect the category history.
4. If a colleague saved a change, check the latest history before trying again. Reopening the category leaves the purchase approved and the payable open if unpaid. Place a separate hold for a disputed payment.

To see the original decision after a correction, open the saved [monthly report](/docs/en/api/period-exports/) and expand the document list.

## Search the inbox

Use [search](/docs/en/api/operations/search-purchase-inbox/) with `received_invoices:read`. It uses POST to keep supplier and invoice filters out of URLs. This operation is read-only. Continue the test example above.

```js
const criteria = { supplier: 'Fornitore', from: '2026-12-01',
  through: '2026-12-31', state: 'approved' }
const seen = new Set()
let cursor
let gaps = 0
do {
  const page = await api('purchase_inbox/search?limit=12' +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), criteria)
  if (page.livemode !== false || page.has_more !== !!page.next_cursor)
    throw Error('Check scope or pagination')
  gaps += page.page.incomplete_files
  for (const file of page.data) for (const row of file.documents) {
    console.log(file.received_invoice, row.body_index, row.purchase)
  }
  cursor = page.next_cursor
  if (cursor && seen.has(cursor)) throw Error('Repeated cursor')
  if (cursor) seen.add(cursor)
} while (cursor)
if (gaps) console.warn('Check incomplete files', gaps)
```

Send `{}` for all files. Use the same body on each call. The stable order is by received file ID, then XML body index. Search a supplier by part of its name or its exact VAT number with or without a country prefix. `number` includes the full suffix. Dates are inclusive document dates. Use `sdi_id`, `received_invoice`, `sha256` or `purchase` to trace a source. The filters combine. Use `category: "unclassified"` for a first categorization and `category: "reopened"` for an open question on an approved purchase.

A page examines up to 20 files, usually 12. It keeps file bodies together. Counts are for the examined files before supplier, document and decision filters. Check `incomplete_files` even on empty pages. A source may lack searchable fields or contain more than the first 50 bodies. Removing document filters reveals these files. Index zero flags a whole-file issue. `missing_metadata` concerns the reference only. Verify the actual evidence before approval.

Ordinary searches use the saved supplier and body fields, current decisions and approved purchases. To consult an older source without saved fields, repeat the search from the first page with `inspect_unindexed: true`. This can read up to two such originals per request through the isolated parser. It saves no new document, index or decision. A file may still be incomplete. Concurrent receipts and decisions can change a running search. Refresh before closing the month.

## Check the evidence

1. In production start from [routed files](/docs/en/api/sdicoop/). A test upload and an [import](/docs/en/api/history/) cannot create a verified delivery. Allow for index lag when paging.
2. [Read the file](/docs/en/api/operations/retrieve-received-invoice/). Check `issues`, the buyer, the supplier and all `documents`, including each body's `issues` and `possible_duplicate`. For `GET /v1/received_invoices/{id}/files/{kind}` choose `original` or `metadata`. Decode `content_base64`, check the size and SHA-256, store privately and keep embedded attachments in the original. For a live original over 4 MiB use its private XML download link.
3. [Post a decision](/docs/en/api/operations/review-received-invoice/) with the file `sha256` and current body `version`, initially 0. Use a one-based `body_index`. Zero is reserved for a file with no readable bodies. Choose `hold` or `exclude` with a `reason` such as `missing_evidence`. Use `reopen` without a reason to return a held or excluded item to review. After a conflict refresh the file and inspect the history before deciding again.
4. Approval is final. Check `eligible` and compare `expected_amount` with the independently verified amount. Approve only a supported unsigned domestic FPR12 TD01 in EUR with complete evidence, consistent totals and at most one simple payment. A supplier VAT number, year and document number can create only one purchase in the workspace.
5. Read `GET /v1/received_invoices/{id}/reviews` for the actor, state and version, and `GET /v1/purchases/{id}` for the purchase. Follow `next_cursor` on `GET /v1/purchases`. Review requires both grants. Agent and legacy unrestricted keys cannot decide.

Signed envelopes, ZIPs, unsupported documents and missing or mismatched evidence require manual investigation. Simulations retain the supplied bytes. Live files that cannot be safely assigned stay in the restricted gateway workflow. They do not appear in a company's inbox. Contact support with the delivery reference through a secure channel if a file is missing. Do not send an attachment by ordinary email or treat the inbox as statutory preservation.

With `events:read` and `received_invoices:read`, follow `received_invoice.created`, `received_invoice.reviewed` and `purchase.created`. The last two include `body_index`. Fetch the file or purchase using its ID. Subscribe explicitly to the topics you need in webhooks.

After approval, [record a supplier payment](/docs/en/api/collections/) with the purchase ID.

## Correct a cost category

Use [cost categories](/docs/en/api/operations/classify-purchase/) to group approved purchases for internal reporting. Continue the synthetic example above with the same two permissions. A category applies to one approved invoice body. It does not determine VAT, tax deductibility or payment.

```js
const purchase = await api('purchases/' + decision.purchase)
const categories = 'purchases/' + purchase.id + '/classifications'
const current = (await api(categories + '?limit=1')).data[0]
if (!current && purchase.livemode === false && purchase.review === decision.id) {
  const entry = await api(categories, {
    source_sha256: purchase.sha256, body_index: purchase.body_index,
    review: purchase.review, version: 0, previous_sha256: null,
    action: 'assign', category: 'services', reason: 'initial'
  })
  console.log(entry.version, entry.record_sha256)
}
```

Read [the history](/docs/en/api/operations/list-purchase-classifications/) with `received_invoices:read`. Start at the first page for the current entry. Use its `version` and `record_sha256` as `version` and `previous_sha256` on the next change. Keep the approved source, body and review ID.

- To fix an error or change the internal allocation, assign a different category with `correction` or `reallocation`.
- For a question after export, send `action: "reopen"` with `category: null` and `missing_evidence` or `needs_review`. The next [period snapshot](/docs/en/api/period-exports/) flags the purchase. Apply `assign` with `reviewed` to resolve it. Earlier reports retain the earlier category.
- A lost reply can be retried by the same caller with the identical request. A replay returns 200 with that version, even if a later entry exists. On 409, reread the purchase and current entry. Ask for review before replacing a competing decision.
- The `purchase.classified` event carries the purchase ID, body index and classification version. Retrieve category details through the API. A reopened category leaves the approved payable unchanged. Use a separate [hold](/docs/en/api/collections/) for a disputed payment.
