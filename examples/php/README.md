# Connect a PHP invoicing system

This example takes a single **new, approved domestic sale** through a durable outbox. It previews the invoice, creates one draft, takes one legal number after approval, queues a separate release and then follows the SdI outcome. It supports the [S.r.l. activities](../../apps/docs/src/content/docs/en/guides/srl.md) for TD01 and compatible TD02 documents. It has no call to another provider.

Start with the isolated test. The hosted transport makes genuine HTTPS requests when given a valid credential. Keep live disabled until the issuer, mandate, activity, opening numbers, exclusive writer, receipt handling and preservation arrangements have been verified independently.

## Try one sandbox sale

The [short PHP example](../../apps/docs/public/examples/first-sale.php.txt) uses a test-only RF01 S.r.l. and PHP 8.1+ CLI. Follow the [first sale guide](../../apps/docs/src/content/docs/en/api/first-sale.md) for a scoped test key and three outcomes. To run that file against the local API and provider worker with simulated transport and no external network, use `node --import tsx examples/php/tests/first-sale.mjs 8.1` or `8.5` with the corresponding local Docker image.

## Run the contract test

Use the repository dependencies on Node.js 22. With the indicated local Docker images available, run from the repository root.

```sh
node --import tsx examples/php/tests/contract.mjs 8.1
node --import tsx examples/php/tests/contract.mjs 8.5
node --import tsx examples/php/tests/direct.mjs 8.5
```

The test uses locally installed `php:8.1-cli` or `php:8.5-cli` with networking disabled. CI pulls a pinned PHP 8.5 image first. The runner also accepts its `php@sha256:…` reference as the argument. It connects a real PHP process over pipes to Fastify, the FatturaPA renderer, an in-memory provider and fictional API credentials. It uses SQLite in memory. It deliberately drops replies after each write, runs a competing sender, rejects stale approvals and checks the transmission history. Two deliberately invalid cursor responses exercise pagination failure. The harness advances its own clock to check that a new year can reuse an annual number and to exercise both sides of the January 2027 FatturaPA schema transition. With PHP and PDO SQLite installed, `local` runs the same pipe test without Docker. No hosted account is needed.

The second suite runs the direct sender against an in-memory provider. It deliberately pauses the handoff so the reader can see the exact state it would observe during a send. It exercises RC, MC and NS, a receipt arriving before the synchronous reply, a later manual download, suspension, changed revisions, hashes and attachment links. It substitutes a fixture verifier and an in-memory object store. Testing the real certificate, signature and custody chain remains a separate release step.

For a provider migration, follow [One writer per issuer](CUTOVER.md) to coordinate existing entry points with the new outbox. It includes a non-persisting preflight and a one-way transfer with a durable record of decisions. It does not change an existing application on installation.

## Prepare a worker

Use maintained PHP with 64-bit integers, PDO MySQL or SQLite, JSON, cURL and a current CA bundle. The example uses syntax supported since PHP 8.1. Install [outbox.sql](outbox.sql) once in a **durable database**, shared by all manual and scheduled senders for that issuer. Use InnoDB with durable commits for MySQL. Give the worker SELECT, INSERT and UPDATE access. Use a dedicated PDO connection with exceptions and autocommit. Disable automatic HTTP replays, including in intermediaries. Never wrap calls in an ambient transaction that could roll back after a remote write.

If you rehearsed with the earlier outbox schema, add the two nullable columns `sealed_sha256 CHAR(64)` and `renewal_digest CHAR(64)` before starting these workers. Freeze the old workers first and preserve every existing claim. Previously numbered rows without a verified digest must stay on hold for manual reconciliation. Do not copy the latest remote digest into an older approval record.

Provision separate company-scoped operational credentials for the same account, mode and company. The example checks the authenticated account, VAT, tax code and fiscal profile on every entry. Test with synthetic identities and matching test keys. Use the hosted [API contract](../../openapi/openapi.v1.yaml) at version `2026-12-01`.

| Worker | Scopes |
| --- | --- |
| Draft a sale | `company:read`, `invoices:write` |
| Draft a linked TD04 | `company:read`, `invoices:write`, `invoices:send` |
| Assign a number | `company:read`, `invoices:issue` |
| Release to SdI | `company:read`, `invoices:read`, `invoices:send` |
| Reconcile | `company:read`, `invoices:read` |

The integrator supplies the trusted configuration, secrets, job store, reviewer authentication and an ownership check. Prevent old scheduled jobs and manual tools from allocating or sending against the transferred register. A separate routing decision must remain exclusive for the entire job, including while a worker is down. Every entry point must honor it. A PHP callback by itself cannot lock a second billing system.

```php
use OpenFatture\Billing\{BillingBridge, HostedTransport, Scope};

require_once __DIR__ . '/BillingBridge.php';

// All values below come from operator configuration or the worker's secret store.
$scope = new Scope($accountId, $companyId, 'test', $issuerVat, $issuerTaxCode);
$db = new PDO($dsn, $dbUser, $dbSecret, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$owns = static fn(Scope $s, string $ref, string $number, string $date, string $digest): bool =>
    $routing->hasExclusiveApproval($s->company, $s->mode, $ref, $number, $date, $digest);
$worker = new BillingBridge($scope, new HostedTransport($workerSecret), $db, $owns);
```

The configuration must be server controlled. Keep secrets out of payloads, logs, traces and command lines. Set `zend.exception_ignore_args=1` and disable request-body logging. Protect both stores, including backups and read access to invoice IDs, identifiers and hashes. The ledger contains no buyer payload or secret. Keep the unmodified job and the approval record separately. Do not rely on the ledger as a legal archive.

## Freeze the inputs and review

Use an immutable opaque source reference per document, such as `sales:3001`. A single booking or order can generate several documents. Money and VAT rates are decimal strings. Pass an explicit date and VAT treatment, an inline domestic buyer, the complete expected number and independently checked amounts. The number is a forecast only. OpenFatture assigns it during finalization.

```php
$job = [
    'reference' => 'sales:3001',
    'expected_number' => '1/01',
    'expect' => [
        'tax_regime' => 'RF01', 'stamp_applies' => false, 'stamp_charged' => false,
        'vat' => '22.00', 'payable' => '122.00',
    ],
    'invoice' => [
        'series' => '01', 'date' => $approvedDate, 'client_reference_id' => 'sales:3001',
        'expected_total' => '122.00',
        'customer' => $approvedTestBuyer,
        'lines' => [['description' => 'Servizio', 'unit_price' => '100.00', 'vat' => ['rate' => '22.00']]],
    ],
];
$draft = $worker->draft($job);
```

The [test fixture](tests/support.php) provides a complete synthetic buyer. Configure the test series and use a date within its opening window. Never derive tax classification from a register code or name. Exclude old stamp lines that would duplicate a calculated charge.

1. Save the draft result and show the actual document to an authorized reviewer. Independently compare recipient and routing, issue date, legal number forecast, VAT, lines, totals, payment terms and stamp decision to the approved source. Verify the review is still current.
2. Save an immutable review record consisting of `approval_ref`, `source_key`, `invoice_id` and every field of `$draft['checks']`. This includes `expected_number`, `expected_date`, `expected_total`, `expected_review_hash` and, after an explicit renewal, `renewal_digest`. The caller authenticates the reviewer and checks the authority to release. Anyone with a draft can compute a matching hash.
3. On the issue worker call `$issuer->finalize($job, $approval)`. The stored version, hash, number, date and total must agree. A finalized invoice still awaits transmission.
4. Only after explicit release, call `$sender->send($job, $approval)`. Use the same frozen approval. Successful queueing produces `pending`. Record no fiscal outcome at this point.
5. The reconcile worker calls `$reader->poll($job)`. Respect API quotas, use bounded backoff on retryable reads and let an operator resolve holds. Send no new writes after an uncertain result.

## Credit a confirmed sale

Use the [linked credit example](tests/credits.php) for one **whole reversal** of an eligible domestic TD01 in RF01 or RF11. Keep an independently verified record of the original, receipts, prior adjustments and authorization to reverse. Review the customer and legal basis before allowing the job. The source must have one confirmed RC or MC in this company and mode. Retain the original receipt separately. Stop for external originals, evidence gaps, recharged duty, previous adjustments, partial credits, several original invoices or unsupported regimes.

- Give the credit its own source reference, series, date, expected number and positive amounts. Use the same `expect` financial controls as the original.
- Add an `original` object containing the verified `id`, `version`, `review_hash`, `number`, `date`, `sdi_id`, buyer `vat_number` and buyer `tax_code`. Include a null key for an absent identifier.
- Set `invoice.origin_invoice` to that ID, `type` to `credit_note` and `document_type` to `TD04`. Supply the original explicit lines. Include new RF11 stamp choices when required. Never supply the buyer, the operation regime or an arbitrary linkage.
- Use the dedicated credit draft credential. This key includes the API's send capability. Isolate it from UI clients and restrict its worker to the draft action. Only the separate release process should use `send()`.

The bridge reads the original, checks the receipt and totals, derives the preview with the frozen buyer and compares all normalized lines, resolved tax IDs and VAT summaries. It then uses `POST /v1/invoices/{id}/credit_note` with the approved version in `If-Match`. It rechecks the original before numbering and release. As for sales, the approval binds the new note's own ID and review hash. The API reserves the remaining credit atomically at numbering. An earlier adjustment may still make that step fail. Preserve the existing draft for investigation.

## Renew a stale draft

A draft can become stale when the issuer profile or the applicable SdI rules change. For example, a January 10 draft can have the same total on January 11 and require a new review. Ordinary draft, finalize and poll operations stop on a stale draft. Never allocate a replacement reference or delete the ledger row to work around this hold.

The [renewal worker](DraftRenewal.php) is optional. Give it the same credential scopes as the corresponding draft worker. Keep the operator decision store separate from the independent financial approval process. On an existing installation, stop the workers and add the nullable `renewal_digest CHAR(64)` column from [outbox.sql](outbox.sql) before enabling renewal. Upgrade all workers together.

```php
// Verify the operator and the full frozen decision in a separate trusted system.
$canRenew = static fn(Scope $s, array $facts): bool =>
    $operatorDecisions->matchesAuthorizedRenewal($s->company, $s->mode, $facts);
$operator = new BillingBridge($scope, new HostedTransport($draftSecret), $db, $owns, $canRenew);
$renewed = $operator->renewDraft($job, $operatorDecisionRef);
```

1. Establish that the source job, assigned worker, remote invoice ID and register forecast still match. Only a locally recorded draft with no financial write intent and no previous number, export, canonical file or transmission qualifies.
2. For the operator decision, compare `action` (`renew_draft`), `operator_ref`, `source_key`, `job_digest`, `invoice_id`, `prior_version`, `prior_review_hash` and the four fresh `expected_*` values. [Client::preview](Client.php) validates the same immutable job and returns its current review hash. The authorization callback must verify these specific facts. A reference alone grants no permission.
3. The worker records `renewing` before its sole conditional PATCH. It repeats the same source reference and total under the stored version. A fresh read must show exactly the next version of this unnumbered draft with the independently previewed content. If another operator already derived that exact version, the worker verifies it without another PATCH.
4. If the response was lost, supply the original job and the same decision to `renewDraft` for read-only reconciliation of the remote record. An unchanged draft or any mismatch remains on hold. Investigate with the operator. There is no automatic replay or reset.
5. On success, review the actual draft again and obtain a fresh independent approval, including all of `$renewed['checks']`. The local `renewal_digest` prevents reuse of an old approval even when the document hash is unchanged. The bridge sends only the four API checks to OpenFatture. Numbering and transmission still require separate actions.

See the [boundary tests](tests/renewals.php) for same-ID sales and credit renewals, interruptions and stale approvals.

## Recover without duplication

| Ledger phase | Action |
| --- | --- |
| `new` | A local claim exists. A draft call may repeat checks before its first write. |
| `creating` | Poll by the exact source reference. Only an unchanged, unnumbered first draft with a matching review can advance. Missing or conflicting results need review. |
| `draft` | Wait for an independent approval. |
| `renewing` | Reconcile only the next matching draft version using the original operator decision. Ordinary workers must stop. |
| `finalizing` | Poll. A matching sealed version with its approved number is recoverable. An unchanged draft needs investigation. |
| `finalized` | Wait for release. Do not hand out or submit the file through a second channel. |
| `sending` or `pending` | Poll the original. Never interpret a timeout or transport acknowledgment as an SdI receipt. |
| `reconciling` | Direct dispatch has started. The provider may already have the file. Poll only. Escalate an unresolved alarm to the operator. A matching, alarm-free receipt on that same attempt can settle it. |
| `delivered` | Confirmed issuance with delivery. Reconcile and retain the evidence. |
| `missed_delivery` | Confirmed issuance with MC. Follow up with the recipient. Do not issue it again. |
| `review` | Preserve evidence and investigate NS, transport failures, operator alarms or ambiguous state. This example has no automatic retry or correction loop. |

The outbox stores the SHA-256 digest of the numbered canonical invoice in `sealed_sha256`. Reconciliation compares it and the reviewed revision even after a later manual download. The bytes prepared for SdI carry a transmission identifier and have their **own** digest. Keep these checks separate. Suspension of a verified direct channel permits reconciliation and evidence reads. It blocks every new write.

A preflight rejection leaves a new source unclaimed. After a write intent the unique source and annual number stay reserved locally, including if PHP throws or the connection closes. Catch `Hold` and route the fixed reason to operations. Other failures also stop the job. Inspect the ledger, the exact invoice, transmission history, register and receipts before any operator intervention. Never delete or reset a row to retry. The bridge deliberately does not automate the release of a held number, corrections after rejection, cross-provider credits, reverse-role billing or legacy imports.

## Transfer the submitted file and receipt

Use a separate worker with exactly `company:read` and `invoices:read`. Schedule it only for reconciled **live direct** attempts. It reads the same ledger and immutable job as the dispatcher. It never uses the manual `/xml` export, which could interfere with dispatch. Retrieve both files via the [transmission file API](../../apps/docs/src/content/docs/en/api/sdicoop.md). Keep the original file names as metadata. Do not treat them as local paths.

```php
use OpenFatture\Billing\{FiscalFiles, HostedTransport};

require_once __DIR__ . '/FiscalFiles.php';

// Reuse the pre-approved company scope. Pin the exact fiscal archive hostname independently.
$files = new FiscalFiles($scope, new HostedTransport($readSecret), $db, $approvedArchiveHost);
$manifest = $files->retain($job, static function (array $metadata, string $xml, string $receipt) use ($custodian): bool {
    return $custodian->commitPair($metadata, $xml, $receipt);
});
```

- Have the custodian store both files atomically, encrypted and access-controlled. Deduplicate by account, company, invoice ID and attempt. Require byte-for-byte identical digests on replay. Acknowledge only after durable storage. Keep an independent custody reference and reconciliation log. A repeated read after a lost acknowledgment must be harmless.
- The worker compares the dispatch record, invoice, single transmission, file names, SdI ID and outcome. It checks both object digests, the prepared size, exact approved host and company path, short link expiry and current state after retrieval. The hosted downloader expects virtual-hosted HTTPS storage without redirects, ports or proxies. The short-lived links grant access to confidential data. Keep them out of traces, redirect responses and tickets.
- RC and MC produce `issued=true`. Keep the delivery follow-up for MC. A rejected file and NS produce `issued=false` and the ledger remains on review. Do not book a sale or automatically resubmit it. An alarm, unconfirmed outcome or additional attempt needs operator review.
- This step trusts the direct receiver's signature verification. It checks transfer integrity and supports evidence handoff. Arrange statutory preservation separately and confirm acceptance with your designated service. No storage or preservation service is provisioned by this example.
