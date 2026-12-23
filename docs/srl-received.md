# Reconcile incoming invoices during a provider migration

Use [reviewReceived](../scripts/migration/received.ts) to compare supplier deliveries against the purchase register for one S.r.l. and one closed receipt window. The tool combines an offline export from the former provider with originals downloaded from OpenFatture. Each delivery must match exactly one independently prepared accounting record.

The result is a review report. It never writes to either ledger, acknowledges a delivery, creates a supplier, posts a journal entry, triggers a payment or changes a routing code. A match establishes agreement between the supplied records and original files. Keep the provider's metadata, envelopes, attachments, receipt evidence and preserved originals separately. The comparison cannot attest to the completeness of an export or verify a digital signature.

## Try it without credentials or network access

From the repository root with Node.js 22 and dependencies installed, run the in-memory tests.

```sh
node --import tsx --test scripts/test/received.test.ts scripts/test/received-http.test.ts
```

The HTTP test uses the real Fastify routes, an in-memory company, a synthetic credential and a simulated artifact store. To inspect a successful synthetic report, run the example below. Its `fetch` function never connects to a server.

```sh
node --import tsx --input-type=module <<'JS'
import { reviewReceived } from './scripts/migration/received.ts'
import { scenario } from './scripts/test/received-fixtures.ts'

const { options } = scenario()
console.log(await reviewReceived(options))
JS
```

## Prepare independent evidence

Choose a closed UTC interval. Include the start and exclude the end. Use the original **receipt instant**, including for an invoice dated in the previous year. Preserve the accounting system's posting time separately. Run overlapping windows again after delayed deliveries and indexing have settled.

Supply an independently verified `expected` control and repeat it exactly in each ledger's `scope`.

| Control field | Required value |
| --- | --- |
| `account`, `company` | Owner account ID `acct_…` and buyer company ID `cmp_…` |
| `mode` | `live` |
| `buyer_vat`, `buyer_tax_code` | The buyer's Italian VAT and corporate tax identifiers, each an 11-digit string. They may differ. |
| `from`, `until` | ISO UTC timestamps ending in `Z`, with `from < until` and `until` no later than the review clock |

Each ledger is a JSON object with `source`, `scope`, `complete`, `row_count` and `rows`. Use `former_provider` for the previous provider's delivery export and `accounting` for the purchase register. Only mark an export `complete: true` after reconciling its source totals and page coverage. The declared row count must equal the array length. A complete former-provider export may contain zero rows. An empty comparison across all sources stays on hold.

Retain duplicate rows. Use the same evidence columns for both sources. Assemble them independently from each system's records and associated original artifacts. Copying one ledger to populate the other defeats the check.

| Evidence field | Meaning |
| --- | --- |
| `sdi_id`, `received_at` | Original SdI delivery ID as a positive decimal string of at most 12 digits and the original UTC receipt instant |
| `sha256`, `byte_length` | Lowercase 64-character hexadecimal SHA-256 and exact positive byte count of the unmodified original XML, up to 5 MiB |
| `body_count`, `body_index` | Both must be the integer `1`. Record the actual counts so that batches are held. |
| `format`, `container`, `issued_by` | For the supported flow use `FPR12`, `xml`, `supplier`. Preserve special roles such as `PP` for review. |
| `buyer_vat`, `supplier_country`, `supplier_vat` | The buyer's VAT number, `IT` and the supplier's VAT number. Keep leading zeroes. |
| `document_type`, `date`, `number` | XML `TipoDocumento`, `Data` as `YYYY-MM-DD` and the exact `Numero`, including all prefixes, separators and series |

Keep names, addresses, amounts, payment instructions, attachments and credentials out of these manifests. Retain the protected full exports for manual review. Supply an offline `readFormerXml(row)` function that retrieves the original bytes for a **one-based** provider row from an immutable local archive. Bind it to a reviewed export index. Avoid resolving arbitrary filenames or URLs from untrusted rows. Any missing, changed or unsupported original holds the review.

## Connect a controlled review process

Use a company-bound operational live key with exactly `company:read` and `received_invoices:read`. Obtain the key from the review process's secret store. Keep keys, presigned links and XML out of command arguments, logs and exception reports. Approve the exact HTTPS storage origin independently before starting. Never trust an origin simply because a link names it.

The module reads no environment variables or files. The calling process supplies both data sources, a private archive reader and the transport. This example shows the integration boundary.

```ts
import { reviewReceived, type ReviewOptions } from './scripts/migration/received.js'

export function inspectWindow(input: Omit<ReviewOptions, 'fetch' | 'now'>) {
  return reviewReceived({ ...input, fetch: globalThis.fetch })
}
```

Pass `expected`, `formerProvider`, `accounting`, `readFormerXml`, `apiKey` and `archiveOrigin` in `input`. Use an origin without a trailing slash. The hosted API is fixed to `https://api.openfatture.com/v1` and version `2026-12-01`. Use a transport that respects redirect rejection, omits cookies and sends no ambient authentication. Disable request and response tracing.

1. `GET /v1/me` checks the credential type, mode, scopes, account, company and expiry. `GET /v1/company` requires a verified, active direct-SdI buyer. `GET /v1/company/profile?mode=live` checks the authoritative VAT and corporate tax identifiers. The company and fiscal profile are checked again after the scan. A profile version change holds the window.
2. `GET /v1/received_invoices?limit=100` follows each opaque `next_cursor`. The current endpoint has no date filter or public subscription mechanism. The example polls all pages and downloads only files received inside the chosen window. Reused cursors, repeated IDs, malformed pages and incomplete pagination hold the review. The default limit is 250 pages. A caller may set `maxPages` from 1 to 1,000. Reaching the limit while more data remains leaves the review incomplete.
3. `GET /v1/received_invoices/{id}/xml` returns a five-minute artifact link. The filename, artifact role and digest must agree with the list entry. The tool refreshes a link once if it expires within five seconds or the storage service returns 403 or 410. Redirects fail on both hops. Storage gets its own GET without API credentials, cookies or referrer.
4. The [public contract](../openapi/openapi.v1.yaml) supplies the digest but omits file size. The tool requires an explicit HTTP `Content-Length`, an unencoded complete body of precisely that length, a matching SHA-256 over the raw bytes and the same independent byte count in the register. It validates the original against the receiver's schema calendar and checks the XML buyer VAT plus any supplied buyer tax code.

## Interpret the report

`examined` counts rows by source. `matched` counts unambiguous pairs. `findings` contains only reason codes, source names and optional one-based row positions. For OpenFatture the position counts in-window files in API order. Keep the original export ordering and a private review index if a reviewer must locate a row later. A new scan can see a different order.

- **Duplicate or conflicting records** produce `duplicate_delivery`, `duplicate_invoice` or `evidence_mismatch`. The tool joins on the SdI delivery ID for a single verified buyer and body. It separately checks the buyer, supplier VAT and country, invoice year and full number. Different suppliers or years can legitimately reuse a number. The same delivery in both inboxes stays on hold.
- **Missing coverage** produces findings such as `missing_delivery`, `missing_register`, `missing_evidence` or `incomplete_ledger`. Recover the source evidence, check quarantine and delayed delivery with both operators, then repeat the window. Quarantined files and the original SdI metadata envelope are outside these public endpoints.
- **Unsupported files and roles** stay on hold. The comparison covers domestic supplier-issued TD01, TD02, TD04, TD05 and TD24 documents only. Route PP roles or series, self-billing, intermediary headers, foreign suppliers, test documents, multi-body files, P7M, ZIP and other formats or document types to specialist review. Preserve the signed container and each body. A replacement XML file cannot serve as original-byte evidence.
- **Identity, artifact or transport failures** also hold the review. Resolve the specific scope, profile, cursor, original, length, digest or link problem before rerunning. A partial match count does not clear a hold.

A `matched` report covers document identity and byte evidence for that window. Accounting still needs to verify every tax summary, line, discount, settlement, due date, credit linkage and payment allocation. Preserve any required originals and evidence before closing the former provider account.

## Triage the live inbox during cutover

Keep one responsible operator on the receipt queue during a routing change. Review the `SdiQueueAge`, `SdiReceiptErrors` and `SdiReceiptDeadLetters` alarms alongside the independent receipt register. An empty company inbox alone cannot demonstrate that the gateway received nothing.

* For a matched `rin_`, verify the original and MT hashes against authorized copies. Compare buyer, source, body count, attachments and every body before approval. The [purchase workflow](../apps/docs/src/content/docs/en/api/purchases.md) records internal decisions. A hold or exclusion cannot reverse the channel acknowledgement. Never re-send a sale to resolve a missing purchase.
* For unmatched, conflicting or unreadable evidence, keep the exact private gateway object and its delivery reference. Check the authenticated channel, delivery ID, buyer VAT and effective routing approval in the restricted environment. An email address, file name, recipient code or supplier assertion alone cannot assign a file. Keep unknown buyers out of all tenants. Send no raw files through support tickets.
* For a transient worker failure, recover the original through the controlled receipt queue after correcting the cause. Confirm one delivery, one metadata file, the same digests and exactly the expected body decisions. Stop if the same delivery ID has different metadata or original bytes. Escalate a signed envelope or ZIP for a supported verification path, keeping the envelope intact. Test simulations are isolated and cannot recover production evidence.
* Compare the approved register and open exceptions separately. Follow up unresolved suppliers before closing the window. Store authoritative evidence and preservation receipts independently of temporary test objects and the gateway's retention period.
