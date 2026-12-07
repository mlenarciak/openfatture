# @openfatture/providers

[Italiano](README.it.md)

The provider SPI, the transmission-attempt model, the rate budget and the send queue, the environment matrix, and the **sandbox** adapter: the in-process SdI simulator of every test mode (PR-22). It is a library. The core (PR-35) stores the records it returns and runs the workers. The `manual`, `aruba` and `pec` adapters arrive with PR-43, PR-27 and PR-56.

Nothing here opens a network connection.

## Modules

| Module | What it does |
| --- | --- |
| `contract.ts` | The SPI every adapter implements (plan §4.2.1): `prepare` (rewrites only `DatiTrasmissione`), `submit` (`accepted`, `validated`, `duplicate`, `rejected`, `deferred`, `unknown`), `reconcile`, `poll`. It also defines declared capabilities (with the **latency allowance**, checked against the rule pack by `assertLatencyAllowance`), `ProviderEvent`s with stable dedupe keys, the `ProviderContext` the core injects, and `ArchivePort`. The idempotency key is `invoiceId:attempt`. |
| `attempts.ts` | The attempt record `TX#<inv>#<n>` and pure transitions. `deriveTransmission` gives the invoice status from the **best attempt** (delivered > not_delivered > submitted > in flight > rejected > failed), with `fiscal_issuance`, the NS 00404 duplicate classification and the `reconciling` rule. |
| `budget.ts` | Token buckets (rolling, and calendar days and years in Europe/Rome), the Aruba buckets of D-07, the stop after a provider 429, the drain order (priority, then legal deadline, then oldest `Data`), fair share, and the `scheduled_for` estimate behind `429 sdi_deadline_at_risk`. |
| `env-matrix.ts` | The (stage, mode, host) assertion (SEC-07), with the typed Aruba host table. |
| `sandbox/` | Magic recipient codes and identifiers, `test_scenario`, the sandbox clock, schema-valid receipts with deterministic identifiers, the adapter, and `sandboxReference()` (exported as `catalogue/sandbox.json`). |

## Attempts and the derived status

- Each `send` creates an attempt. The core applies `submit()`'s answer with `applySubmitOutcome`, each event with `applyEvent` once the clock reaches its `occurred_at`, a reconcile with `applyReconcile`, and an operator choice with `applyOperatorDecision`.
- `deriveTransmission(attempts)` returns `status` (`submitting` with `phase` `queued`, `in_flight` or `reconciling`; `submitted`; `delivered`; `not_delivered`; `rejected`; `transmission_failed`), `fiscal_issuance` (`issued` for RC and B2B MC, `pending` in flight, otherwise `not_issued`), the best attempt, the duplicates and the operator alarm. The result does not depend on the order of the attempts.
- **An NS never overrides an RC or MC on another attempt.** An NS 00404 on a resubmission is `duplicate_of_earlier_attempt` when an earlier attempt may have reached SdI. SdI's uniqueness check ignores the files it rejected, and a file the provider refused never reached SdI. A duplicate keeps the invoice out of `rejected`. If the earlier attempt's outcome is unknown, its number is listed in `lookup`.
- **`reconciling`** (SEC-06): `unknown` and a provider `duplicate` (Aruba 0034) force one `reconcile()`. If it finds nothing, the attempt stays `reconciling` with `operator_alarm`. `nextAction` then answers `await_operator`, never `submit`. The operator either resubmits the same bytes under the same key or marks the attempt failed.
- SdI's outcome is final for a file. SdI evidence (an RC, for example) still overrides a provider-side failure.
- `canSendAgain` allows a new attempt only after a rejection or a transmission failure.

## The send queue and budgets

`send` is never refused for budget: it queues (API-06, ADR-0007). `compareQueueItems` drains by priority class, then by the legal deadline (`transmissionDeadline` in `@openfatture/domain`: TD01 and TD05 within 12 days, TD24 by the 15th of the next month), then by the oldest `Data`. `planDrain` caps a company at 20% of the hourly budget while others wait, unless its item is due. `estimateSend` drains the item's queue position through every bucket it consumes. It returns `at_risk` when the expected reception plus the adapter allowance would pass the deadline. That is the only case `send` is refused (`429 sdi_deadline_at_risk`, not retryable). After an Aruba HTTP 429, `stopBucket` empties the bucket for a whole window. Requests are never retried with backoff.

## The environment matrix

| Stage | Test mode | Live mode |
| --- | --- | --- |
| `prod` | sandbox | `manual`; Aruba production when `arubaEnabled` |
| `dev` | sandbox | Aruba DEMO when `arubaDemo` |
| `ci` | none | Aruba DEMO (the contract suite) |
| `selfhost` | sandbox | `manual`, `pec` |

`assertEnvironment({ stage, mode, host, flags })` throws `EnvironmentMatrixError` for anything else, for example (prod, live, DEMO host) and (dev, live, production host). Hosts match the typed table exactly, over https on the default port.

## The sandbox

The sandbox runs **the same validator as live** (`validateInvoiceXml`, with the schema of the reception date) and answers with real SdI codes. It chooses an outcome in this order:

1. a `TF` scenario or `TF00000`: the provider refuses synchronously, and nothing reaches SdI;
2. the validator: what SdI would reject is rejected with the same codes. An L0 failure reports only L0 codes, because SdI stops there. Otherwise every L1 and L2 code is reported, plus the registry lookups of the magic identifiers. 00404 uses the registry of files the simulated SdI accepted;
3. the per-send `test_scenario`, then a magic recipient code;
4. otherwise RC.

| Value | Where | Outcome |
| --- | --- | --- |
| `RC00000` | recipient code | delivered (RC) |
| `MC00000` | recipient code | not delivered (MC): issued, in the customer's AdE area |
| `NS` + an official SdI code, e.g. `NS00423` | recipient code | rejected with that code and SdI's own description |
| `TF00000` | recipient code | transmission failed at the provider |
| `SL00000` | recipient code | delivered after 48 hours of sandbox clock |
| `00305001984` | customer P.IVA | NS 00305 |
| `XXXSBX80A01H501Y` | customer codice fiscale | NS 00306 (00324 next to a P.IVA) |
| `UNKNOWN` | recipient code | NS 00311 |

- `NS` with a code SdI does not use (`NS99999`) is a plain recipient code. The sandbox never invents a code.
- The magic identifiers are checksum-valid, as an unregistered real number would be. Office code 198 and the name code `SBX` are assigned neither by AdE nor by the synthetic generator.
- **In live mode none of these values means anything** (`sandboxMeaning('live', …)`). OpenFatture neither refuses nor rewrites them.
- `test_scenario`: `{ "outcome": "RC" | "MC" | "NS" | "TF", "errors": [...], "delay": "PT2H" }`, test mode only (`parseTestScenario`). `errors` are 1 to 200 official codes, NS only. `delay` is an ISO 8601 duration of at most `P30D`, not allowed with TF.
- **Speed**: `instant` (the default) or `realistic`: NS in 1 to 30 minutes, RC and MC in 5 minutes to 6 hours, fixed by the attempt.
- **Clock**: an offset per company that only moves forward (`advanceSandboxClock` with `by` or `to`). Delays and `SL00000` run on it.
- **Receipts**: B2B `MessaggiFatturaTypes_v1.0`, schema-valid. `Hash` is the SHA-256 of the file as transmitted, and timestamps are in Europe/Rome. The IdSdI is 12 digits from SHA-256 of `invoiceId:attempt`. Receipt file names are `<invoice file>_RC_001.xml`. The invoice's own file name comes from a stream seeded by the attempt and is reserved in the test-partition registry, never in the live `FNAME#` guard. The schema's `ds:Signature` is a placeholder (`urn:openfatture:sandbox:unsigned`) that no verifier accepts, and `Note` says that the receipt is simulated.
- The adapter is stateless. `submit` returns the scheduled events and records accepted invoice keys in the core's `SandboxRegistry` (test partition), so a later file with the same number gets a real 00404. Sending the same attempt again gives the same answer. The adapter refuses to run outside test mode.

`catalogue/sandbox.json` holds all of this in IT and EN for the docs (PR-60) and `GET /v1/meta/sandbox` (PR-35). Regenerate it with `npm run catalogue:gen -w @openfatture/providers`; a unit test fails when it is stale.

## Sources

- Codes and descriptions: Elenco controlli 2.1 (https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf), in `@openfatture/fatturapa` `sdi-codes.ts`.
- Receipts: MessaggiFatturaTypes v1.0 (vendored in `@openfatture/fatturapa`), SdI specifications 1.8.5 All. B-1 (receipt file names).
- Aruba limits and hosts: https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html [R:aruba-api §3, §5].
