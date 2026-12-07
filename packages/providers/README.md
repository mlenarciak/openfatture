# @openfatture/providers

[Italiano](README.it.md)

The provider SPI, the transmission-attempt model, the rate budget and the send queue, the environment matrix, and the **sandbox** adapter: the built-in SdI simulator that every test mode uses (PR-22). It is a library. The core (PR-35) stores the records it returns and runs the workers.

Nothing here opens a network connection.

## Modules

| Module | What it does |
| --- | --- |
| `contract.ts` | The SPI every adapter implements (plan §4.2.1): `prepare` (rewrites only `DatiTrasmissione`), `submit` (`accepted`, `validated`, `duplicate`, `rejected` (a provider refusal before SdI, not an NS), `deferred`, `unknown`), `reconcile`, `poll`. Declared capabilities, with the **latency allowance** checked against the rule pack (`assertLatencyAllowance`, FISC-10). `ProviderEvent`s with stable dedupe keys, structured `SdiError`s, the `ProviderContext` the core injects, `ArchivePort`, and `assertSubmitOptions`. The idempotency key is `invoiceId:attempt`. |
| `attempts.ts` | The attempt record `TX#<inv>#<n>` and pure transitions. `deriveTransmission` gives the invoice status from the **best attempt**, with `fiscal_issuance`, the NS 00404 duplicate classification and the `reconciling` rule. `canSendAgain` says whether a new attempt may start. |
| `budget.ts` | Token buckets (rolling windows, and calendar days and years in Europe/Rome), the Aruba buckets of D-07, the stop after a provider 429, the drain order, fair share, and the `scheduled_for` estimate behind `429 sdi_deadline_at_risk`. |
| `env-matrix.ts` | The (stage, mode, host) assertion (SEC-07), with the typed Aruba host table. |
| `sandbox/` | Magic recipient codes and identifiers, `test_scenario`, the sandbox clock, schema-valid receipts with deterministic identifiers, the adapter, and `sandboxReference()` (exported as `catalogue/sandbox.json`). |

## Usage

The core drives an attempt like this (persistence, queueing and the clock are the core's):

```ts
import { applyEvent, applySubmitOutcome, deriveTransmission, idempotencyKey, newAttempt, sandboxProvider, type TransmissionAttempt } from '@openfatture/providers';

const ctx = { mode: 'test', clock: () => new Date(), artifacts, sandbox: { company: 'cmp_01J…', registry } } as const;
const file = await sandboxProvider.prepare({ invoice_id, attempt: 1, canonical }, ctx);
const prepared = await artifacts.put(file.bytes, 'application/xml');
const submission = { invoice_id, attempt: 1, idempotency_key: idempotencyKey(invoice_id, 1), prepared, file_name: file.file_name };

let attempt: TransmissionAttempt = { ...newAttempt({ invoice_id, number: 1, adapter: 'sandbox', now: new Date() }), prepared };
const outcome = await sandboxProvider.submit(submission, {}, ctx);
attempt = applySubmitOutcome(attempt, outcome, new Date());
// Apply each event once the (sandbox) clock reaches its occurred_at.
for (const event of outcome.kind === 'accepted' ? outcome.events ?? [] : []) attempt = applyEvent(attempt, event);

deriveTransmission([attempt]); // { status: 'delivered', fiscal_issuance: 'issued', … }
```

## Attempts and the derived status

- Each `send` creates an attempt. The core applies the outcome of `submit()` with `applySubmitOutcome`, each event with `applyEvent` once the clock reaches its `occurred_at`, a reconcile with `applyReconcile`, and an operator choice with `applyOperatorDecision`. `nextAction(attempt, now)` tells the worker what to do next: `submit`, `wait` (until `retry_at`), `reconcile`, `await_operator`, `await_events` or `none`.
- Every event names its file. `applyEvent` refuses, with `AttemptEventMismatchError`, an event that names no file or belongs to another one (adapter, file name, IdSdI, receipt name). A receipt whose `Hash` differs from the prepared file is kept but flagged (`hash_mismatch`, with the operator alarm until the operator acknowledges it, §3.7). The check is skipped for a provider that signs the file (`provider_signs`), whose receipts hash the signed `.p7m`.
- `deriveTransmission(attempts)` returns:
  - `status`: `submitting` (with `phase` `queued`, `in_flight` or `reconciling`), `submitted`, `delivered`, `not_delivered`, `rejected` or `transmission_failed`;
  - `fiscal_issuance`: `issued` for RC and B2B MC, `pending` while in flight, otherwise `not_issued`;
  - the best attempt, the duplicates, the attempts to look up, the operator alarm, and SdI's `errors` or the provider's `issues`.

  The result does not depend on the order of the attempts.
- **An NS never overrides an RC or MC on another attempt.** An NS 00404 on a resubmission is `duplicate_of_earlier_attempt` when an earlier attempt may have reached SdI. SdI's uniqueness check ignores the files it rejected, and a file the provider refused synchronously never reached SdI. A duplicate keeps the invoice out of `rejected`.
- **When no earlier attempt is known to be at SdI**, every earlier failed attempt that may be the original is listed in `lookup`, for one reconcile each. If none is found, the operator alarm stays on. The operator then imports the original's receipt, which `applyEvent` accepts on a failed attempt, or rules the 00404 a plain rejection (`dismiss_duplicate`). `operatorChoices(attempts)` lists the decisions the console offers at each moment; `applyOperatorDecision` given the invoice's attempts accepts only those. An NS 00404 on attempt 1 is an ordinary rejection: its code tells the user the number is already at SdI.
- **`reconciling`** (SEC-06): `unknown` and a provider `duplicate` (Aruba 0034) force one `reconcile()`. A certain match resumes the attempt, with the file name the provider assigned. A probable match waits for the operator (`confirm_candidate`, `reject_candidate`). A miss leaves the attempt `reconciling` with the operator alarm on, and it is never resubmitted automatically. The operator either resubmits the same bytes under the same key or marks the attempt failed.
- Deferrals that waiting cannot fix (`binding_inactive`, `storage_full`, `quota_exhausted`) raise the operator alarm and wait for the operator (`resume`). A provider or auth outage without a `retry_after` waits 15 minutes (`DEFAULT_OUTAGE_WAIT_MS`).
- SdI's outcome is final for a file. Later state changes are ignored, but notifications that do not change the state are kept. SdI evidence (an RC, say) still overrides a provider-side failure. A failure the provider reports after accepting the file (`provider_failed`, Aruba "Errore elaborazione") may have reached SdI.
- `canSendAgain(attempts, { mode, test_scenario })` returns `{ ok: true }` after a rejection or a transmission failure. Otherwise it returns a reason: `open_attempt`, `awaiting_operator` or `already_issued`. In test mode, an issued invoice may be sent again with a `test_scenario`, to rehearse a resubmission (the quickstart's "resend with a test_scenario NS 00404"). The simulated SdI then answers 00404 whatever the scenario says, except a TF scenario, which the provider refuses before SdI.
- B2B only. PA outcomes (EC01, EC02, DT, AT, and the `contested` issuance) arrive with v1.1.

## The send queue and budgets

- **`send` is never refused for budget: it queues** (API-06, ADR-0007).
- **Drain order** (`queueOrder(today)`): priority class first, then the legal deadline (`transmissionDeadline` in `@openfatture/domain`: TD01 and TD05 within 12 days, TD24 by the 15th of the next month), then the oldest `Data`.
  - Deadlines from today on come first, earliest first. The adapter allowance is a worst case for the warnings (`late`, `at_risk`), not a reason to send an invoice due today after one due later.
  - Deadlines already passed come next, so they do not jump the line.
  - Items with no deadline come last. A corrupt priority drains last instead of stopping the drain.
- **Resend after an NS:** if the rejected file was sent on time, the deadline is the later of the legal one and 5 days after the rejection, as circ. 13/E/2018 allows (`rejected: { sent_on, rejected_on }`).
- **Self-invoices** (TD17, TD18, TD19) get a deadline with PR-49, which adds them.
- **Fair share** (`planDrain`), in three steps, linear in the queue after the sort:
  1. Items due by `due_by` go first, day by day. Within a day, companies take turns, the one served least this hour first, so what is due today never waits for what is due later.
  2. Then, class by class, a company at 20% of the hourly budget waits while another company in the same class waits; the class uses what is left before the next class.
  3. Budget nobody else can use now is not left idle.
- **The estimate** (`estimateSend`) finds the item's place in the drain (`planDrain` with the worker's `drain` options; otherwise the drain order) and when every bucket a send consumes will have tokens for that many sends together. It returns `scheduled_for` and `expected_by`, which is `scheduled_for` plus the adapter allowance.
  - `at_risk` is set when a send that can be on time now would miss the legal deadline by `expected_by`. This is the only case `send` is refused (`429 sdi_deadline_at_risk`, not retryable).
  - A send that can no longer be on time is accepted with `late`, because queueing cannot make it worse.
- **Provider 429:** after an Aruba HTTP 429, `stopBucket` empties the bucket for a whole window. Requests are never retried with backoff.
- **Robustness:** buckets refuse a limit below 1, and a corrupt record has no tokens. A state written by a clock that ran ahead never freezes them, and a calendar period never moves back. A budget that is not a number drains nothing.
- **Assumptions where Aruba is unclear** (the conservative reading):
  - 50 MB of downloads a day, in decimal megabytes;
  - the annual quota runs on the calendar year (Q-1).

## The environment matrix

| Stage | Test mode | Live mode |
| --- | --- | --- |
| `prod` | sandbox | `manual`; Aruba production when `arubaEnabled` |
| `dev` | sandbox | Aruba DEMO when `arubaDemo` |
| `ci` | none | Aruba DEMO (the contract suite) |
| `selfhost` | sandbox | `manual`, `pec` |

- **`assertEnvironment`:** `assertEnvironment({ stage, mode, host, flags })` throws `EnvironmentMatrixError` for anything else, for example (prod, live, DEMO host) or (dev, live, production host). An unknown stage or mode is also refused (`unknown_environment`), and flags count only as own properties.
- **Accepted targets:** a target must be a plain `https://host/path` on the default port, with no credentials and nothing that only a lenient URL parser accepts. Hosts must match the typed table exactly.
- **Errors** name the host only, never the full target.
- **`assertArubaEndpoints`** checks a client's auth and ws endpoints together, each in its own role.
- **Building the client:** build it from `ARUBA_HOSTS`, never from the string that was checked.
- **`assertSubmitOptions(mode, host, options)`** refuses a `test_scenario` outside test mode, and any dry run against Aruba production. No synthetic upload ever goes to production.

## The sandbox

The sandbox runs **the same validator as live** (`validateInvoiceXml`, with the schema of the reception date) and answers with real SdI codes. It chooses an outcome in this order:

1. a `test_scenario` with outcome TF, or `TF00000` on a send without a `test_scenario`: the provider refuses at once, and nothing reaches SdI;
2. the validator: what SdI would reject is rejected with the same codes, whatever the scenario. An L0 failure reports only L0 codes, because SdI stops there. Otherwise every L1 and L2 code is reported, plus the registry lookups of the magic identifiers. 00404 uses the simulated SdI's memory of the company's files (by year, or by full date when the new file has Art73; a TD04 only against a TD04);
3. the send's `test_scenario`, then a magic recipient code;
4. otherwise SdI's routing [Allegato A 1.10 §1.5.5]: `0000000` without a PEC address gives MC (the invoice is in the customer's AdE area, as for most consumers in production), and any other code gives RC.

| Value | Field | Outcome |
| --- | --- | --- |
| `RC00000` | `customer.delivery.recipient_code` | delivered (RC) |
| `MC00000` | `customer.delivery.recipient_code` | not delivered (MC): issued, in the customer's AdE area |
| `NS` + an official SdI code, e.g. `NS00423` | `customer.delivery.recipient_code` | rejected with that code and SdI's own description |
| `TF00000` | `customer.delivery.recipient_code` | transmission failed at the provider, on every send without a `test_scenario` |
| `SL00000` | `customer.delivery.recipient_code` | delivered after 48 hours on the sandbox clock |
| `UNKNOWN` | `customer.delivery.recipient_code` | NS 00311 |
| `00305001984` | `customer.vat_number` | NS 00305 |
| `XXXSBX80A01H501Y` | `customer.tax_code` | NS 00306 (00324 next to an Italian P.IVA) |

- Recipient codes fit customers that have one (`it_business`, `it_entity`). A consumer (`it_individual`) has none: the sandbox gives MC, as SdI does, and a `test_scenario` chooses any other outcome. `catalogue/sandbox.json` lists the customer types each value fits.
- A value shaped like a magic code that is not one (`NS99999`, `RC00001`) is a plain recipient code, which the sandbox delivers. `sandboxMeaning` calls it a `look_alike`, so the API can warn. The sandbox never invents an SdI code.
- The magic identifiers are checksum-valid, as an unregistered real number would be. No real surname gives the surname code `XXX`. The name code `SBX` and the office code 198 keep both values apart from the synthetic generator's output.
- **In live mode none of these values means anything** (`sandboxMeaning('live', …)`). OpenFatture neither refuses nor rewrites them. `looksLikeSandboxValue` lets the API add a warning.
- **`test_scenario`**: `{ "outcome": "RC" | "MC" | "NS" | "TF", "errors": [...], "delay": "PT2H" }`, accepted in test mode only (`parseTestScenario`).
  - `errors` holds 1 to 200 official codes and is allowed with NS only.
  - `delay` is an ISO 8601 duration of at most `P30D`, not allowed with TF.
  - A refusal carries stable codes (`test_scenario.delay_too_long`, …) with JSON pointers, parameters and IT/EN messages. The API answers 422 with them. `assertSubmitOptions` uses the same code, `test_scenario.not_allowed_in_live`.
- **Speed**: `instant` (the default) or `realistic`. With `realistic`, a rejection (NS) arrives 1 to 30 minutes after sending, and a delivery (RC) or non-delivery (MC) 5 minutes to 6 hours after. The delay is always the same for the same invoice.
- **Clock**: an offset per company that only moves forward, at most 10 years ahead (`advanceSandboxClock` with an ISO 8601 `by` in weeks, days, hours, minutes or seconds, or an RFC 3339 `to` with a real date; `SandboxClockError` otherwise). Delays and `SL00000` run on it. The core writes a new offset only if it is not smaller than the stored one.
- **Receipts**: B2B `MessaggiFatturaTypes_v1.0`, schema-valid.
  - `Hash` is the SHA-256 of the transmitted file, and timestamps are in Europe/Rome.
  - The IdSdI is 12 digits from SHA-256 of `invoiceId:attempt`.
  - Receipt file names are `<invoice file>_RC_001.xml`.
  - `Descrizione` is SdI's description, the detail and the FatturaPA path, never a value of the file. `Suggerimento` is the Italian hint.
  - The schema's `ds:Signature` is a placeholder (`urn:openfatture:sandbox:unsigned`) that no verifier accepts. `Note` says in IT and EN that the receipt is simulated. `isSandboxReceipt` recognises the method or the Note, so live receipt import refuses it; a live receipt must also carry SdI's valid signature (PR-23).
- **Errors** are structured (`SdiError`): code, SdI's description, IT/EN summary, detail, FatturaPA path, IT/EN hint, and `origin`. `origin` says whether the error comes from SdI's checks or from a simulated outcome, where the file itself may be valid. The sandbox has no render pointers: the core maps `fatturapa_path` to the invoice field.
- **Statelessness and determinism**: the adapter keeps no state. `submit` returns the scheduled events and keeps the simulated SdI's memory in the core's per-company `SandboxRegistry`. SdI decides files one at a time: an accepted file is recorded with an atomic, versioned `record`, so of two concurrent files with one number the second to record gets 00404. The first answer for an attempt is stored, so submitting it again gives the same answer, receipt bytes included.
- **File names**: the invoice's file name comes from a stream seeded by the attempt. The sandbox never writes a `FNAME#` guard and never raises 00002 by itself (`NS00002` still simulates it). The core keeps sandbox IdSdIs and file names out of the global `SDIID#` and `PREF#` tables.
- **Sealing**: the adapter refuses to run outside test mode, with a network port or a file-name guard in its context, or on a file without the test-mode marker (SEC-02). A batch is a transmission failure (`sandbox_batch_not_supported`).
- **Reference data**: `catalogue/sandbox.json` holds, in Italian and English, the data for the docs (PR-60) and `GET /v1/meta/sandbox` (PR-35): the magic values with their API fields and customer types, the precedence, the `test_scenario` fields and refusal codes, the speeds, the clock, the error origins, the sandbox's provider issues, the receipt conventions, and every SdI code with its official description, summary, hint, source and the sandbox value that reproduces it. Regenerate it with `npm run catalogue:gen -w @openfatture/providers`; a unit test fails when it is stale.

## Not yet here

- Persistence, the provider worker, the scheduler, `send`, the test helpers (fire any notification, received-invoice fixtures, clock advance, reset) and `GET /v1/meta/sandbox`: PR-35.
- The `manual` (PR-43), `aruba` (PR-27, with the host allowlist in the `http` port) and `pec` (PR-56) adapters.
- PA invoices and their outcomes: v1.1.

## Sources

- Codes and descriptions: [Elenco controlli 2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) and [Allegato A 1.10](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_) (routing, §1.5.5), in `@openfatture/fatturapa` `sdi-codes.ts`.
- Receipts: MessaggiFatturaTypes v1.0 (vendored in `@openfatture/fatturapa`), SdI specifications 1.8.5 All. B-1 (receipt file names).
- Resend after an NS: [circolare AdE 13/E/2018](https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d), q. 1.6.
- Aruba limits and hosts: [Aruba API documentation](https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html) [R:aruba-api §3, §5].
