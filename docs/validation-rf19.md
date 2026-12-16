# RF19 local validation

Reviewed on 15 December 2026 against the branch based on [PR #42](https://github.com/mlenarciak/openfatture/commit/b72a24874bc6d9c613e5653221d5dc81c301ff5c). The product under test is the Italian and English **test-mode** workspace. For the live site and the release boundary, see the [production record](deployment.md#release-status-and-verification).

Start with the [Italian walkthrough](../apps/docs/src/content/docs/it/guides/forfettario.md) or [English walkthrough](../apps/docs/src/content/docs/en/guides/forfettario.md). Use the [API quickstart](../apps/docs/src/content/docs/en/api/quickstart.mdx) to reproduce a test invoice without the browser.

## Reproduce the main scenario

1. Use a fresh checkout. Follow [local setup](../README.md#run-locally) and start `npm run dev:pilot`. This binds the API to loopback with an in-memory store, a shared synthetic identity, offline VIES and a local provider worker. Restarting the API clears the pilot data.
2. Open `http://localhost:5173` in a clean browser context. To exercise first-run setup, do this before creating any companies by script. Follow the walkthrough using the fictional identifiers. Review the legal text, complete the profile and start a first invoice.
3. For a test customer with recipient code `RC00000`, enter a fee of €1,000.00. With this profile’s 4% surcharge and stamp charged to the customer, the preview and XML should both give €1,042.00. Change one input and verify the previous file check clears.
4. Save, reopen and check the draft. Finalize and choose a simulated rejection. Inspect `00305`, reopen the invoice, correct it and select delivery. Expect two attempts with the same invoice number. The XML includes `DOCUMENTO DI PROVA`. Never transmit this file.
5. Separately, with the pilot still running, use `npm run pilot:verify`. The [Node](../apps/docs/public/examples/forfettario.mjs) and [Bash](../apps/docs/src/examples/forfettario.sh) examples each create a separate test business, assign number 7 and check the receipt. Both stop on a regular demo server without the explicit `localPilot` marker.

The amounts below describe this software’s test fixtures. The [RF19 guide and its sources](../apps/docs/src/content/docs/en/guides/forfettario.md) explain the assumptions. Confirm the settings for an actual business with its adviser.

## Workflow evidence

| Scenario | What the tests require | Reproduction |
| --- | --- | --- |
| Sign-up and first acceptance | Invitation, confirmation code, return through PKCE, consent, guarded steps, reload, profile review, first invoice | [Browser journey](../tests/browser/forfettario.spec.ts), [onboarding](../tests/browser/onboarding.spec.ts), [sessions](../tests/browser/session.spec.ts) |
| Account and profile | Explicit account when several qualify, profile version conflict, reload and reapply, preserved bank metadata, frozen finalized document | [Model checks](../apps/web/test/onboarding.test.ts), [HTTP profile](../apps/api/test/companies.test.ts), [pilot](../tests/browser/pilot.spec.ts) |
| Customers and catalogue | Manual VAT entry, private customer, PEC, foreign business, pagination and search, independent line copies, catalogue edit and removal | [Customers](../apps/api/test/customers.test.ts), [RF19 cases](../apps/api/test/forfettario.test.ts), [workspace](../tests/browser/workspace.spec.ts) |
| RF19 totals | €77.47 and €77.48 without surcharge, charge vs absorb, €1,500 → €1,562 or €1,502, sole trader and professional fund cases, XML and preview agreement | [API and renderer](../apps/api/test/forfettario.test.ts), [web model](../apps/web/test/invoices.test.tsx) |
| Guardrails | Unsupported trader defaults refused. Private health case blocked at XML, numbering and send. Stale versions refused before overwrite. | [RF19 cases](../apps/api/test/forfettario.test.ts), [invoice lifecycle](../apps/api/test/invoice-lifecycle.test.ts) |
| Draft and finalization | Locale-aware decimal input, unsaved edits, single-line target total including an unreachable amount, preview, validation, expected total, number allocation and XML download | [Keyboard and mobile](../tests/browser/invoices.spec.ts), [workspace](../tests/browser/workspace.spec.ts), [API](../apps/api/test/invoices.test.ts) |
| Correction and cancellation | Unnumbered draft deletion, highest-number restriction, rejected invoice reopened under its original number, separate attempt history | [Workspace](../tests/browser/workspace.spec.ts), [send and worker](../apps/api/test/send.test.ts) |
| Delivery and recovery | RC, MC, NS and transport failure, early notification on a delayed attempt, connection lost after a committed send, no automatic duplicate write | [Send](../apps/api/test/send.test.ts), [browser](../tests/browser/workspace.spec.ts) |
| Ownership and navigation | Two companies, history and reload, status and date filters, cursor pages, read-only view, permission and cross-company checks | [Workspace](../tests/browser/workspace.spec.ts), [authorization matrix](../apps/api/test/authz-matrix.test.ts) |
| Public surfaces | Italian and English landing, theme, interactive example, demo reset and sample payments, legal pages, keyboard and 320 px layouts | [Public demo](../tests/browser/public-demo.spec.ts), [language checks](../tests/browser/i18n.spec.ts) |
| Developer guides | Exact guide bodies run against handlers, examples served byte-for-byte, searchable reference, nested fields, problem URLs, rejection links, CSP, script-free navigation | [Examples](../apps/api/test/docs-examples.test.ts), [docs in Chromium](../tests/browser/docs.spec.ts) |

## Checks and results

The main run used Node 24.14.0, npm 11.9.0 and Chromium. A fresh local clone installed the lockfile offline with Node 22.24.0 and npm 10.9.9 to match the [CI runtime](../.github/workflows/check.yml). The checks through offline CDK synthesis passed on both versions with a disposable DynamoDB Local instance and the pinned Python dependencies. The counts below include each suite once. The browser suite ran under Node 24.

Use [the storage instructions](../packages/storage/README.md) to enable the database suites locally. Run `npm run check` before the browser tests so they see a fresh docs build.

| Check | Local result |
| --- | --- |
| `npm run check` | TypeScript, lint, builds and **1,608 tests passed**, no skips. API 492, FatturaPA worker 6, gateway 78, web 181, domain 352, FatturaPA 157, providers 82, storage 36, infrastructure 133 and scripts 91. |
| `npm run test:operations` | **46 operations on 32 paths** exercised through Fastify. Every documented 2xx or 3xx status and at least one 4xx per operation were observed. This reruns the API tests already counted above. A deliberately filtered run failed on missing operations as expected. |
| `npm run openapi:check`, `openapi:web:check`, `openapi:lint` | Committed contract and generated client current. Spectral reported zero warnings or errors. The CI-pinned oasdiff 1.37.0 found no breaking changes from `b72a248`. |
| `npm run test:e2e` | **68 Chromium tests passed** in one run. 48 covered the application and 20 covered the documentation, including print, no-script navigation and the simulated CloudFront policy. |
| `npm run docs:site`, `docs:check`, `test:docs` | 340 generated HTML pages. 32 authored pages across both languages, eight fiscal pages, zero translations pending, internal links checked. Five approved inline script hashes. All 16 docs checker tests passed. |
| `npm run sdi:check`, `test:integration`, `fatturapa:oracle` | 23 offline checks, 15 integration tests and 152 fixture verdicts matched. The independent lxml check also accepted the XML saved by the Bash tutorial. |
| Production web build | First load 176.08 KiB gzip, one visitor 322.53 KiB. Both increases fit the existing 15 KiB budgets. |
| Deployment preparation | Published legal versions unchanged. Offline CDK synthesis used a dummy account and disabled lookups. The pinned gateway image built and returned `ok` / `test-only` as a non-root process in a read-only container with networking disabled. |

## Browser results

The invited-user journey uses a local Cognito substitute. It checks the incoming mock token before passing the demo identity to the local API, and supplies an empty legacy company list. The pilot and workspace tests run real HTTP calls against isolated local servers. Selected tests simulate a failure, a role, a lookup or another service to exercise the recovery path. Automated accessibility checks cover the tested states only.

The separate documentation preview served all 691 site files byte-for-byte, including both localized versions of the 46 operations, 69 rejection cases per language and 53 shared problem pages. The A4 export produced three pages for each RF19 walkthrough and four pages for each API quickstart. Every page contained body text. The 21 distinct internal PDF link destinations resolved in the build.

## Scope limits

- No production application sign-in took place, no invitation or OTP was delivered by a real provider and no customer or public authority received a document. The public home page, static guide availability, API metadata and AWS stack status were checked read-only.
- Simulator receipts and successful schema validation cannot establish live SdI acceptance, regulatory compliance, signing or preservation. External VIES, hosted storage credentials, actual Cognito delivery and an accredited end-to-end exchange remain unverified in this run.
- Each operation has response coverage. Exhaustive combinations of every role, payload, network failure and provider are outside that metric. The [session guide](../apps/docs/src/content/docs/en/api/requests.md) distinguishes available credentials from the contract’s key formats.
- The RF19 dashboard summarizes numbered invoices. Cash collections, income tax estimates, bank reconciliation and linked credit notes are outside this workspace. The separate browser demo uses synthetic payment data.
