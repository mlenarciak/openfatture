# One writer per issuer during handover

Use [CutoverGate](CutoverGate.php) with the [PHP bridge](README.md) when a source application is replacing a billing provider. The example records who owns each source and serializes decisions on one row for an Italian VAT number in one mode. It is an optional application-level control. A channel can still receive calls from any old worker, manual tool, credential holder or client that bypasses it.

Before any transfer, enumerate every writer. Include local numbering, file creation and regeneration, retry queues, scheduled jobs, manual forms, file uploads, interactive API access and the provider's portal. Either enforce the shared gate or disable the path and independently confirm it is stopped. Keep read-only access for outstanding outcomes and archive retrieval.

## Set up the database and approvals

Install [cutover.sql](cutover.sql) once on the same authoritative database used by all source workers for an issuer. It uses InnoDB on MySQL or a shared SQLite file on a single machine. Use transactional durability, exception mode and dedicated autocommit connections. No replicas or caches may decide ownership. Rehearse database outage, failover and restore procedures. Reconcile all remote and local effects before using a restored copy.

Separate administrative code from invoice workers. Restrict changes to one reviewed control service. Keep the route event journal append-only. The ordinary dispatcher only needs SELECT on the route and source tables alongside its own [dispatch ledger](outbox.sql) permissions. Store approvals separately. Never let a browser, invoice payload or provider choose a binding, authorize a release or supply the complete approval policy.

The control service receives a server-side `Scope`, PDO and callback. Its final argument is a unique lower-case SHA-256 digest of the independently recorded decision. The callback must authenticate the decision, confirm that it is still authorized for this exact issuer, API account, company, mode, action and facts, and check any required second approval. The digest alone proves no authority. The example records it once across all actions. Give each decision a distinct ID before hashing it. Keep the full approval records and timestamps in protected storage.

```php
use OpenFatture\Billing\{CutoverGate, InvoicePlan, Scope};

require_once __DIR__ . '/CutoverGate.php';

$control = new CutoverGate($scope, $adminDb,
    static fn(Scope $s, string $action, array $facts, string $digest): bool =>
        $approvals->authorizes($s, $action, $facts, $digest));
```

Every mutation acquires the same issuer row through a conditional write. It commits the state, version and event together. A lost response means read and reconcile the journal against the authoritative decision store. Never repeat an external action on the strength of a local timeout. The gate stores identifiers and job facts as digests. Treat the tables and backups as sensitive.

## Drain the old writer

1. Install the route once with `$control->install($approval)`. This starts frozen. If the previous channel must still finish work under the gate, explicitly request `install($approval, drainLegacy: true)` instead. Neither mode permits new direct releases.
2. Exclude every previously processed or reserved source using `exclude($reference, $proof)`. Include all years and earlier register assignments. Use one immutable `table:id` per fiscal document. A booking, bill, credit, payment and transmission attempt may have different identities. An excluded source cannot be sent through either code path.
3. During a supervised drain, call `beginLegacy($reference, $step, $proof)` before each applicable legacy action. The steps `allocate`, `prepare` and `send` increase in that order. The approval service must verify prior history, especially when starting mid-sequence. No step may repeat, including after a timeout. The example has no automated correction or resubmission path.
4. Call `closeLegacy($reference, $step, $completionProof)` only after independently establishing exactly what happened. For a submission, check the exact file and final receipt or establish that the call had no effect. If a number, outcome or attempt is uncertain, keep the intent open. Capture and resolve traffic already in flight before the gate was installed separately.
5. Call `freeze($proof)` once if draining. The old writer cannot start another step. Reconcile late evidence and exclusions while frozen. Any unresolved intent prevents the transfer.

## Approve the openings and transfer

Use the prior provider's complete inventory, source registers and independently retained receipts. Review buyer and supplier roles, totals, all earlier credits, held numbers, cancellations and previously queued work. Confirm the new company and the mandate. Have the accounting owner approve each opening separately. The gate accepts unpadded positive annual numbers with a suffix, such as `124/01`.

```php
$control->opening('01', 2027, 124, '2027-01-03', $openingProof);
$control->transfer($approvedLegacyReferences, $transferProof);
```

These example values are illustrative. Configure the matching series via the company API separately. Each register floor can be added only once, while frozen or paused. Verify the approved series, first unallocated number, last issue date and earliest permitted date against the destination. The source floor cannot predict a concurrently assigned number. The API checks the actual next number, date, total and review hash at finalization.

Supply the complete independent list of excluded and drained references, once each, to `transfer`. The control service must verify the inventory digest and count against the approved snapshot. For this digest use compact, unescaped-slash JSON arrays and lower-case hexadecimal SHA-256. Hash `["IT", issuerVat, mode]` first. Hash the array of that issuer digest and each full reference. Sort these key strings in ascending byte order. Hash the resulting JSON array. The database must match this list exactly under the lock. The count alone cannot identify a substituted document. Do not recover a missing control list by reading the route table itself.

## Release new work

Use a separate read connection for the dispatcher's ownership callback. Keep the controls out of the invoice worker's process.

```php
use OpenFatture\Billing\{BillingBridge, HostedTransport};

require_once __DIR__ . '/BillingBridge.php';

$reader = new CutoverGate($scope, $readDb);
$drafts = new BillingBridge($scope, new HostedTransport($draftSecret), $dispatchDb, $reader->owns(...));
$proposed = $drafts->preflight($job);
```

- Preflight uses read, validate and preview calls. It checks the source reference and destination register without creating a draft, assigning a number or reserving a route. The proposal grants no permission. Review the approved source and its ownership in the source application first.
- In the control service call `$control->release(new InvoicePlan($scope, $job), $releaseProof)` for that immutable job. The facts to verify are the reference, complete number, issue date and job digest. Check the billing policy, legal identity, original approvals and current freeze evidence. Only a source with no old owner or conflicting annual number can receive this permission. It reserves a forecast locally. Resolve any discrepancy before proceeding.
- Supply `$reader->owns(...)` to **every** writer, including the renewal worker. Create the draft, compare it to the proposal and obtain a fresh financial approval as described in the [bridge guide](README.md). Check access again at number assignment and release. A route decision never replaces the reviewer's approval of the actual invoice.
- For an incident use `pause($proof)`. Reconcile all outstanding calls and use `resume($newProof)` only after a new review. A pause cannot cancel an operation already past its admission check. There is no reverse transfer, automatic fallback, reset of a claim or reuse of a held number. Keep both sets of records until reconciliation and preservation are complete. Approve an explicit opening for the next year while paused.

## Verify locally

Run the [direct-channel simulation](tests/direct.mjs) described in the bridge guide. [Cutover scenarios](tests/cutover.php) include a freeze racing with admission, a missing outcome, an equal-count substitution, stale decisions, duplicate document or number, a changed account, annual rollover and pauses before draft, issue and send. All credentials, evidence decisions and callbacks in these tests are fictional.
