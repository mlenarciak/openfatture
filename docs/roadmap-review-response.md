# Roadmap review response

> **Italiano:** la [sintesi in italiano della roadmap](roadmap.it.md) riassume anche le decisioni. Questo documento elenca, per ogni rilievo della revisione, la decisione presa e dove è applicata.

This is the in-repo copy of the response to the adversarial review of plan v1, sanitised like the [roadmap](roadmap.md). Section references (§n) point into the roadmap. Research citations (`research/<key>.md`) refer to the internal research reports, which are not published in this repository.

- **Review:** the adversarial review of plan v1 (6 blockers, 34 major, 20 minor; 60 findings), an internal planning artifact
- **Final plan:** [roadmap.md](roadmap.md) (plan v2), which is self-contained and replaces plan v1. Decisions are recorded as [ADRs](adr/README.md)
- **Date:** 2026-11-30
- **Outcome:** **55 accepted, 5 partially accepted, 0 rejected.** All 6 blockers are accepted in full. Each partial acceptance applies the finding's intent and declines one specific recommendation, with a reason backed by evidence.

## Evidence re-checked for this response

| Claim in the review | Checked against | Result |
| --- | --- | --- |
| PR-08's `ALLOW_REFRESH_TOKEN_AUTH` plus rotation conflicts with the repo's own note | `infra/src/application-stack.ts:86` ("Explicit flows avoid Cognito's default REFRESH_TOKEN_AUTH, which conflicts with rotation."); the client uses `authFlows: { userSrp: true }` | Confirmed |
| The Data stack holds the pool; App adds the DataKey log policy | `infra/src/data-stack.ts`; `application-stack.ts` (`data.encryptionKey.addToResourcePolicy`, `log-group:*`) | Confirmed. The key policy lives in Data, so narrowing it is a Data deploy. v2 PR-05 is owner-approved |
| WAF cannot attach to an HTTP API; the Lambda limit is 400, shared | `research/aws-live-state.md` §1 items 7 and 10, R7 | Confirmed |
| The apex certificate is us-east-1 and covers the apex only | `infra/src/custom-domain.ts` (requires a us-east-1 ARN); aws-live-state ("SAN openfatture.com only") | Confirmed. A docs or API subdomain behind CloudFront needs a new us-east-1 certificate and a bootstrap, which shaped the SEC-05 and ARCH-07 choices |
| 00403 rejects only a date after SdI reception | `research/fatturapa-sdi-rules.md` lines 242, 313, 705 | Confirmed. No SdI rule enforces date order within a series |
| Gestione Separata freelancers may have no PEC | `research/ade-setup.md` §4.4 ("No PEC obligation found" for professionals without an albo) | Confirmed; `pec_challenge` is not offered to them |
| The new TUIR art. 234 keeps both quarterly and monthly rules | `research/forfettario.md` §2.1 item 2, §15 item 2 | Confirmed [S]; now U-21 |
| €5,000 non-relevant purchase exemption | `research/fatturapa-sdi-rules.md` §12; `research/forfettario.md` §8.3 | Confirmed [S]; added as an advisory |
| Receipts carry `Hash` | `research/fatturapa-sdi-rules.md` §0 item 3 and the RC/MT rows | Confirmed (B2B schema); used for FISC-05 |
| Aruba Route A has no API and the data belongs to the Premium holder; Route B delega | `research/aruba-api.md` §14.1, §14.2, §14.5 | Confirmed |
| `dryRun` tier and 0034 semantics unknown | `research/aruba-api.md` §6.2, §6.4, §18 Q1/Q8 | Confirmed |
| The local checkout is one commit behind | `git` (read-only): local `bedb826`, `origin/main` `39c5ae6` | Confirmed |

## Fix-before-coding list (review rows 1 to 8)

| # | Review item | Status in v2 |
| --- | --- | --- |
| 1 | Proof of P.IVA control (SEC-01) | Done: §4.8, D-18, PR-34, PR-50, PR-58 |
| 2 | Platform model (API-01, UX-05) | Done: §2.2, §4.7–4.8, D-17, PR-25, PR-29, PR-50 |
| 3 | Test mode cannot touch the real world (SEC-02) | Done: §2.1.4, §4.8, PR-13, PR-25, PR-38 |
| 4 | Re-spec PR-08 (ARCH-01) | Done: Identity stack, PR-07 then PR-15, PR-19 |
| 5 | Sign-up closed until ready (ROAD-01) | Done: §2.1.1, D-19, PR-15, PR-24, OPS-F |
| 6 | Redesign indexes; guard items (ARCH-02) | Done: §4.5 access-pattern table, PR-14, PR-18, PR-26, PR-28 |
| 7 | Fiscal original; stop locking test and unsent (FISC-05, SEC-10) | Done: §3.7, §4.9, PR-11, PR-31, PR-43 |
| 8 | Chronology as a warning; reopen and void (FISC-01, FISC-09) | Done: §2.1.4, §3.8, PR-31, PR-48 |

## Finding-by-finding response

### Blockers

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| **SEC-01** | Accepted | A new `vat_verification` state on the company (§3.3, §4.8, D-18). Methods in order: `aruba_delegation` (the Route B delega is the proof), `pec_challenge` (OTP to a PEC the operator confirms in INI-PEC or a visura; not offered where no registered PEC exists), and `operator_kyc` for the pilot (a recorded checklist; no document copies stored). SPID via an aggregator is v1.1 (Q-20). The state gates Aruba binding requests, `aruba` live activation, automated live email to third parties and `ROUTE#` inbound routing. P.IVA uniqueness (`VATCLAIM#`) applies to **verified companies only**, so squatting is impossible. The operator uses only the verified contact. Added to the threat model (§5.7) and risks (R-16). The `manual` route needs no verification, because the user uploads under their own SPID. PRs: PR-34, PR-50, PR-58 |
| **SEC-02** | Accepted | Test mode is sealed (§4.8, D-05). Email goes only to verified members; everything else is captured in "Posta di test" (`MAIL#`, PR-38). Test PDFs are watermarked, and test XML carries a first Causale "DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI" (PR-13). Of the two options offered, **the fiscal profile is partitioned per mode** (`PROFILE#live` authoritative, `PROFILE#test` a copy with `reset_from_live`). Live-profile writes require live credentials (PR-25). In live, automated email needs a verified company, a fixed subject and per-company rate limits that tighten on bounces, on a dedicated SES configuration set (PR-07, PR-38) |
| **API-01** | Accepted | An `account` owns companies, members and keys (§3.3, D-17). `GET/POST /v1/companies` ships in v1 (PR-25), with `/v1/company` as the alias. **Account keys** (with a required `OpenFatture-Company`) and company keys (PR-29). Hosted **activation links** for end-companies carry verification and mandate acceptance (PR-50, PR-55). The docs state plainly that hosted Aruba needs a per-company human step and that `manual` and self-host do not (§2.2, PR-60) |
| **ARCH-01** | Accepted | A new **Identity stack** between Data and App owns the new pool, its triggers, the domain, branding, the client and the group (§4.1, §4.7, D-04). Data keeps only the legacy pool and its export. The WAF association lives in App (App → Identity), so there is no cycle. The SES identity, DKIM and MAIL FROM deploy first (PR-07); PR-15 is gated by the deploy script on `VerifiedForSendingStatus=true`. **No `ALLOW_REFRESH_TOKEN_AUTH`**; refresh goes through `/oauth2/token` (PR-15, PR-19). A synth test fails on cross-stack cycles (PR-02) |
| **ARCH-02** | Partially accepted | **Accepted:** an access-pattern table written first (§4.5, ADR-0006), with keys derived from it. GSI1 = `CMP#c#m#<TYPE>` → `<date or name>#…`, one `gsi1pk` per item, an `INCLUDE` projection of list attributes (PR-18; amended in PR-18: `ALL` by orchestrator decision). Lookups by customer use materialised `XCI#` items in the same transaction. `client_reference_id` uniqueness uses `UNQ#` guard items. A sparse GSI2 (`DUE#`, `OPEN#`, `UNDISP#`, `OPSQ#`), KEYS_ONLY (PR-26), with both attribute names reserved from PR-14. **Not accepted:** customer-VAT **uniqueness**. Several customers can legitimately share a P.IVA (different offices, recipient codes or PEC addresses). v2 uses non-unique `XCV#` lookup items and a `duplicate_vat` warning instead (§2.1.6, PR-28) |
| **ROAD-01** | Accepted | Sign-up is **invite-only** through the pre-sign-up trigger (`INVCODE#`, PR-15). The gate opens only when onboarding is live, the legal pages are published in IT and EN with a named controller, and D-01 is taken (§2.1.1, D-19, OPS-F, owner-approved). A new legal-pages and consent PR (PR-24); the build fails if controller placeholders remain while the gate is open. D-01 now records the user-migration-trigger method if prod moves later (§4.7) |

### Security

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| SEC-03 | Accepted | `fatturapa_overrides` is now an **allowlist** of typed paths (§3.4). A last-line invariant in the worker after `prepare()` asserts identity, number, date, regime, mode and hash, and fails closed (§3.4, PR-35) |
| SEC-04 | Accepted | Every tenant-supplied byte is served via 5-minute presigned S3 URLs with attachment disposition, octet-stream for attachments and `nosniff`, never inline from our origins (§5.5, PR-42). The readable view is rendered only from the parsed model, and PIs are ignored. XAdES-enveloped and base64/PEM p7m are supported. Fixtures for script-in-XML, an SVG attachment and a stylesheet PI (PR-23) |
| SEC-05 | Accepted | The public API moves to a **REST API with a regional WAF ACL** (per-IP rate rules, IP reputation), which the reviewer offered as an alternative. The same ACL is associated with the Cognito pool (PR-10, PR-15). CloudFront plus WAF was not chosen because both the CloudFront certificate and a CLOUDFRONT-scope ACL need us-east-1, where no bootstrap exists [aws-live-state]. Reserved concurrency on every function with Σ ≤ 150 (PR-04, infra test). Checksum rejection before any DynamoDB read, plus a negative cache (PR-10, PR-29) |
| SEC-06 | Accepted | Attempts are their own records (`TX#`); status is derived from the best attempt; an NS never overrides RC/MC on another attempt; NS 00404 on a resubmission is classified as a duplicate (§3.8, PR-22). One reconcile, then `reconciling` plus an operator alarm. **No automatic resubmission** until Aruba answers Q-4 (PR-27, OPS-G) |
| SEC-07 | Accepted | The environment matrix is stated (§2.3). The prod stage holds **no DEMO secret** and exposes no `/aruba/demo/` route. DEMO runs only from CI or an optional dev stage. The (stage, mode, host) assertion is tested (PR-22, PR-44, PR-51). Binding checks use **read calls only**; no upload is ever sent to production Aruba as a probe (PR-27) |
| SEC-08 | Accepted | (a) Invitation acceptance requires the invited email (PR-33). (b) Operators are a Cognito group managed only by an AWS administrator, with mandatory TOTP checked at console sign-in (PR-15, PR-34). (c) Creator ≠ approver; owner and admin do not bypass (PR-33). (d) The "advanced settings" claim is removed; Plus is not assumed (§4.7). (e) The password policy is 12+ characters with no composition rules, plus email OTP sign-in (PR-15) |
| SEC-09 | Accepted | An **allow-list of global unicast** after resolution (`ipaddr.js`), IPv4-mapped normalised first, with IP pinning. HTTPS only **in both modes**. Test vectors for `::1`, `::ffff:`, NAT64, `0.0.0.0/8`, `192.0.0.0/24`, `198.18/15`, ULA and link-local (§5.4, PR-41) |
| SEC-10 | Accepted | FiscalArchive has **no default retention**. Only **live fiscal originals and receipts, copied at the terminal SdI outcome**, are locked for 11 years; NS records for 2 years; audit for 11 years (no longer "permanently"). Test, pre-send, unsent and voided documents stay in the unlocked `Workspace` with lifecycle rules. Table exports go to `Backups` with a 90-day expiry (§4.9, §5.6, D-21, PR-11, PR-21, PR-43) |
| SEC-11 | Accepted | A new `Workspace` bucket holds imports and downloads with lifecycle rules, and uploads use a presigned POST with `content-length-range` (PR-11, PR-42). Idempotency no longer stores response blobs at all (PR-36). `Artifacts` is untouched |
| SEC-12 | Accepted | A separate **`fatturapa-worker`** Lambda with no DynamoDB or Secrets Manager permissions runs parse, unwrap, ZIP, XSD and PDF (§3.1, PR-20). CI uses `npm ci --ignore-scripts`; WASM and ASN.1 versions are pinned; npm provenance on publishing (PR-02, D-23) |

### API design

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| API-02 | Partially accepted | **Accepted:** `expected_total` (`422 total_mismatch` with the breakdown); per-invoice overrides `stamp_duty.charge_customer` and `social_security.recharge`; derived lines marked `derived: true` and stripped on write; the idempotence property `derive(derive(x)) = derive(x)` (§2.2, §3.4, PR-09, PR-31). **Not adopted as proposed:** a persistent `amounts_are: gross\|net` mode. Instead, `target_total` on preview solves for the unit price, or reports that the total is unreachable, which serves the "invoice exactly what I charged" case. A persistent gross mode would make every later edit ambiguous about which figure is fixed, because rivalsa and bollo rounding make some totals unreachable |
| API-03 | Accepted | Top-level `type` (`invoice`, `credit_note`, `debit_note`, `self_invoice`) and a signed `totals.revenue_effect`. Self-invoices get **their own collection**, `/v1/self_invoices`, with `supplier_details` (§2.1.4, §3.3, PR-31, PR-49). The summary nets credit notes (PR-37) |
| API-04 | Accepted | `IDEMP#` is written in the business `TransactWriteItems` with the resource ID; a 60 s lease with a fencing token; required on live creates and fiscal actions; scoped by concrete path (§2.2, PR-36). A replay returns the stored status with the resource's current representation, which is documented. Fault-injection test for commit-then-timeout |
| API-05 | Accepted | Strings only, with one regex per kind; canonicalisation before fingerprinting; negative unit prices allowed with half-away-from-zero rounding; an advance-deduction golden case; TD01/TD24 totals must be > 0 (§2.2, §3.6, PR-03, PR-09) |
| API-06 | Accepted | `send` always queues (`submitting` with `phase: queued`, `scheduled_for`, `invoice.queued`). The scheduler drains by legal deadline with fair share. 429 only when the 12-day term would be breached. Budget shown in readiness; quotas published (§2.2, §4.2.5, PR-22, PR-35, PR-44) |
| API-07 | Accepted | Magic identifiers (00305, 00306, 00311) and a per-send `test_scenario` (§2.2, PR-22). In live, look-alike codes carry no meaning and are not rejected; `422 sandbox_value_in_live_mode` is removed |
| API-08 | Accepted | `invoice.submitting`. `collections` kept for issued invoices (the forfettario cash principle), with `payments` added for received invoices in place of `mark_paid`. `POST /v1/companies` instead of the verb path. `503` with `Retry-After` for provider unavailability. `403 live_mode_not_activated`. The company header is required on every company-scoped session call; account-scoped routes (`/v1/session/*`, `/v1/me`, `/v1/companies…`, `/v1/fatturapa/*`) take none, and a company key naming another company gets `403 company_mismatch` (PR-01 review). The §-reference error no longer applies (§2.2, §3.8, PR-10, PR-25, PR-39) |
| API-09 | Accepted | Keys belong to the company or account. The role is checked at creation and recorded; owners are notified when the creator is removed (§2.2, §5.2, PR-29, PR-33) |
| API-10 | Accepted | (a) Re-derive on every write and at finalize; `derivation_stale` on read (PR-09, PR-31). (b) `send{finalize:true}` (PR-35). (c) Sandbox SLO p95 5 s measured in CI, plus `sdk.invoices.waitFor` (PR-35, PR-46). (d) A default sort per list is documented and enforced by Spectral (§2.2) |

### Usability

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| UX-01 | Accepted | Path F is **two screens (about 13 inputs)** of invoice-critical data. ATECO and coefficient, the 5% attestation, the GS rate, eligibility flags, YTD collections, linked parties and foreign suppliers move to **cockpit cards** after the first validated invoice (§2.1.2, PR-08, PR-30, PR-47). The scripted timing test is replaced by a production funnel metric plus a moderated test with three real forfettari (human task) |
| UX-02 | Accepted | A fourth card, "Sto integrando OpenFatture", creates sandbox-only companies with synthetic, checksum-valid identities and regime presets, and shows a test key immediately. These companies can never go live (§2.1.2, PR-08, PR-25, PR-30). The stateless `fatturapa/*` endpoints work with any test key (PR-20) |
| UX-03 | Partially accepted | **Accepted:** "professionista o impresa?" in Paths F and O (`activity_kind`); studio associato / associazione professionale (withholding and cassa, no REA) and associazione / ente in Path S; REA required only for Registro Imprese forms (§2.1.2, PR-08, PR-17, PR-32). **Partially:** RF02 (minimi) sits under "Altro regime" in Path F as asked, but v1 **does not issue** RF02 invoices. It explains why and offers a waitlist, because the minimi wording and rules were not researched, and the plan's rule is "do not guess fiscal rules" (non-goal 14, D-16) |
| UX-04 | Accepted | "Registra acquisto dall'estero" is the primary entry and fixture, with an optional PDF (§2.1.5, PR-49, PR-54). The N6.x trigger is removed; TD16 stays v1.1 |
| UX-05 | Partially accepted | **Accepted:** `manual` (guided F&C upload with receipt import and `Hash` matching) is the **default hosted live path from day one**, with exact labels (PR-43, PR-55). Aruba is presented as "invio automatico, su richiesta", with a stated turnaround, a tracker and turnaround alarms (§2.1.3, §4.2.3, PR-58). **Not accepted:** evaluating another intermediary *before* investing in the Aruba PRs. The mission names Aruba via the reseller as the hosted provider. The Aruba work is DEMO-first, off by default and only 4 PRs (PR-27, 44, 51, 58), so the investment risk is bounded, and the SPI keeps a second adapter cheap. Evaluating one is recorded as Q-21 and a v1.1 candidate |
| UX-06 | Accepted | The **PEC adapter** ships in v1 for self-host (PR-56, docs in PR-61). Own-Aruba and `sdi-direct` are dropped from the first self-host release (non-goal 7, D-26) |
| UX-07 | Accepted | Option A: a **token handler** on `api.openfatture.com` with an encrypted `__Host-` HttpOnly, SameSite=Strict refresh cookie, a CSRF header and an Origin check; ADR D-20 (§4.7, PR-19). The residual same-origin risk from `/docs` is documented and mitigated by hash-only script CSP |
| UX-08 | Accepted | An offboarding checklist (§2.1.9, PR-50, PR-55). The Route A removal guard (attestation, or 30 days and two reminders) (PR-58). Premium-expiry operator alarms at 90/60/30 days and tenant notices (PR-44) |

### Fiscal correctness

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| FISC-01 | Accepted | Date order is an L3 **warning** (`numbering.date_order`), with a separate-series suggestion. Hard errors remain only for another year and a future date. The claim is tracked as U-24 for the commercialista (§2.1.4, §3.5, PR-09, PR-31). Research confirms 00403 is the only SdI date rule |
| FISC-02 | Accepted | U-19 `recharge_in_social_security_base` (default exclude pending sign-off); the evaluation order is fixed in `derive()` (lines → social security on lines → bollo trigger → recharge line → final social security); both variants in the golden table (€1,562.00 / €1,562.08) (§3.4, PR-09) |
| FISC-03 | Accepted | `activity_kind` asked in F and O; a new `it_entity` party type (denomination + CF, no P.IVA); `is_withholding_agent` per customer, with defaults by type; withholding only for professionals. The c.67 Causale is printed on all forfettario invoices by default (U-23, configurable) (§3.3, §3.4, PR-08, PR-09, PR-17, PR-28) |
| FISC-04 | Accepted | For forfettario services to EU businesses: VIES and Intrastat L3 advisories, an "Inversione contabile" Causale as U-20 (marked reviewer-unverified), and a checklist entry. Put to the commercialista with U-05 (§3.4, PR-17) |
| FISC-05 | Accepted | Three named artifacts: `canonical`, `prepared` per attempt, and `fiscal_original` (Aruba `includeFile`; for manual and PEC, matched by the receipt's `Hash`). `…/xml` returns the fiscal original when it exists, and `OpenFatture-Artifact` says which one was returned (§3.7, PR-31, PR-43, PR-44) |
| FISC-09 | Accepted | `reopen` (number kept, new revision) and `void` (only the highest number of the series and year; releases the number), plus a pre-finalize warning (§2.1.4, §3.8, PR-31, PR-48). The alternative of numbering at `send` was considered and not chosen: the manual route needs the number inside the file before the user uploads it, and the preview shows the number |
| FISC-06 | Accepted | Default = keep the AdE 2026 wording until the commercialista chooses or AdE publishes; the dual citation is an option, not the default; the spelling is consistent; one dismissible banner per company (§3.4, §3.9 U-01, PR-47) |
| FISC-07 | Accepted | The TD17/18/19 `Data` default per case (U-25); the payment frequency moved to the register (U-21); the ≤ €5,000 non-relevant exemption as an advisory (§2.1.5, PR-49) |
| FISC-08 | Accepted | `tax_id` is optional for `foreign_individual`. No silent default: the company sets `foreign_consumer_placeholder` once, with a suggestion marked "da confermare"; each use is recorded in `defaults_applied` (U-22). SdI does not check foreign `IdCodice` (§3.3, §3.4, PR-08, PR-09) |
| FISC-10 | Accepted | Per-adapter latency allowances in the rule pack (Aruba 2 days, PEC 1 day, manual 0), used by the guardrails with the reason shown (§2.1.4, §3.10, PR-09, PR-48) |
| FISC-11 | Accepted | Random allocation in the 62⁵ space with a conditional guard, an optional user prefix character, and the 00002 fix documented (§3.7, PR-13, PR-43) |
| FISC-12 | Accepted | At €100k: a blocking banner, an explanation with sources, "contatta il commercialista" and a switch to Path O. No automatic TD05 (§2.1.7, PR-39) |

### Architecture

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| ARCH-03 | Accepted | Job state lives in `JOB#` items with `next_attempt_at`, lease and fence. The worker always deletes the SQS message; the scheduler re-enqueues due jobs from GSI2 `DUE#`. A stuck-transmission sweep and alarm. The worker timeout is 60 s, asserted in an infra test (§4.4, PR-35) |
| ARCH-04 | Accepted | (a, b) Per-(event, endpoint) `DLV#` state, with short retries by SQS `DelaySeconds` and long retries by the scheduler, never by mutating messages or visibility (EventBridge one-shot schedules were considered; the GSI2 sweep is simpler and cheaper). (c) A circuit breaker, a per-endpoint concurrency cap and the deliverer's reserved concurrency. (d) An UNDISP reconciliation sweep against the 24 h stream window. (e) Filter on `eventName=INSERT`. (f) One filter list, `EVT#/JOB#/DLV#/AUD#`. (g) Bisect, 10 retries, an on-failure SQS destination, and an `IteratorAge` alarm. Stream view type `NEW_IMAGE` (§4.4, PR-14, PR-21, PR-41) |
| ARCH-05 | Accepted | The finalize algorithm is written out: a consistent counter read, render, validate, a content-addressed write to the unlocked Workspace, a conditional transaction, and number-only substitution on conflict with bounded retries. Retention is applied later (§4.5, PR-31). Limits of 500 lines and 256 KB JSON; event snapshots never carry lines (§3.3) |
| ARCH-06 | Accepted | The repository port is defined at the **key-value level** (`packages/storage`), with one contract suite for Dynamo, memory and SQLite, and entity logic above it (PR-14, PR-52). One self-host flavour, Docker; the CDK single-company path is marked unsupported. Self-host auth is OIDC plus a bootstrap token, with no home-made password system (D-26) |
| ARCH-07 | Accepted | `/docs/*` gets its own CloudFront behaviour and response-headers policy, with **script hashes generated at build time**. Scalar "try it" is disabled. An e2e check fails on CSP violations for search and the API reference. The subdomain fallback is documented (§6, PR-12) |
| ARCH-08 | Accepted | Name-pattern conditions `log-group:Openfatture-<stage>-*` and `/aws/lambda/Openfatture-<stage>-*`, plus an infra test that every log group matches. A separate owner-approved Data deploy (§4.6, PR-05) |
| ARCH-09 | Accepted | The tenant ceiling is stated in D-07 (≤ 50 Aruba bindings, ≤ 8,000 Aruba invoices per year on Tier 0, upgrade trigger at 70%), with a sweep-lag metric and alarm, a soft limit on new bindings, and a hosted-quotas docs page (§4.2.5, PR-44, PR-60) |
| ARCH-10 | Accepted | XSD and rule set chosen by **expected reception date** (send time + adapter allowance) and re-validated at send (§2.2, §3.5, PR-13) |

### Roadmap

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| ROAD-02 | Partially accepted | **Accepted:** milestone **M1, the walking skeleton** (forfettario profile → draft → preview → finalize → sandbox send → status, API and web), with merge and deploy priority and an exit criterion in production (§8.1). Every large v1 PR is split along the seams named: v1 PR-12 → PR-29 + 36; v1 PR-15 → PR-25, 28, 33, 37; v1 PR-19 → PR-22, 35, 43, 50; and the rest per the mapping table. The dependency graph is fixed: GSI1 (PR-18) precedes customers (PR-28) and lists, and a script check found no wave or dependency inconsistency across all 61 PRs. **Partially:** M1 has **21 PRs, not "about ten"**. The other findings require each stateful change to deploy alone (key policy, buckets, TTL and stream, GSI1, GSI2) and the Identity stack to deploy twice for SES (ARCH-01), and the libraries are split for reviewability. Five of the 21 have no deploy |
| ROAD-03 | Accepted | Decisions are recorded as proposals for the owner in PR-01: the licence split (Apache-2.0 libraries, AGPL-3.0-or-later server; D-22); the repo goes public after M1 plus a security review; npm scope ownership and owner-only publishing with provenance (D-23); CLI binary `ofa` (D-24); "free during the pilot" on sign-up, with the per-cedente cost owner named (D-25). Branch protection is enabled when the repo goes public (D-11, OPS-E) |
| ROAD-04 | Accepted | The deploy boundary is written down (§8.0). Agents deploy App-only and web-asset diffs after the preflight and review. Data, Identity and SdiTest changes, DNS, Cognito, the sign-up gate and the first live-transport enablement need the owner's approval of the saved diff; the PR-01 review adds security-broadening App diffs on fiscal credentials and every `arubaEnabled` or live-transport change, and the SdiTest retained IDs to the protected list. Approval is enforced by the preflight's `--owner-approved <diff-sha>` (PR-02). `npm run baseline` starts every PR (fetch + baseline check) |

### Remaining minor items (usability and operations)

| ID | Decision | What changed, or why not |
| --- | --- | --- |
| UX-09 | Accepted | Pro-forma PDF from any draft ("Pro forma – documento non valido ai fini fiscali"), with no number and no SdI (§2.1.4, PR-38, PR-48). Removed from the non-goals |
| UX-10 | Accepted | "Fatto" = "confermato da te", upgraded silently to "verificato" on the first inbound invoice; no timer nag (§2.1.3, PR-50, PR-55) |
| UX-11 | Accepted | Manual VoiceOver and NVDA passes are required in PR-30, 32, 40 and 55. The mobile editor is a single column with a preview step. PDFs are untagged, the limitation is documented, and the HTML view is the accessible alternative. Managed-login pages are outside our control, which is documented (§2.1.1, §2.1.4, §8.0, §10) |
| ROAD-05 | Accepted | Mailboxes `support@`, `abuse@`, `privacy@` and `security@` through an owner-chosen provider; SES inbound in eu-south-1 is not assumed [U]. `security.txt` and a static status page. A dedicated SES configuration set with reputation alarms. One documented restore drill before the live pilot. DMARC `rua` once a mailbox exists (PR-07, PR-24, PR-45) |

## New items introduced by this revision (for the next reviewer)

- Uncertainty register items **U-19 to U-25** (§3.9).
- Decisions **D-17 to D-26** (§9.1).
- Risks **R-16 to R-21** and open questions **Q-8, Q-13, Q-14, Q-20, Q-21, Q-24** (§9).
- A new PR for legal pages and consent (PR-24), VAT verification (PR-34), ops basics (PR-45), a manual adapter (PR-43), a PEC adapter (PR-56) and the fatturapa worker (PR-20).
