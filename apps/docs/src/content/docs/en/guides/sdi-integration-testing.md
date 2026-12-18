---
title: Before testing the SdI integration
description: Run the offline suite, distinguish the sandbox from an external TEST channel and record the evidence needed for interoperability.
sidebar:
  order: 6
migrated_from: docs/sdi-integration-testing.md
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/fatturazione/sdi/ws/trasmissione/v1.1/SDICoop_trasmissione_v1.1.pdf#page=5
  - https://www.fatturapa.gov.it/export/documenti/Servizi_Massivi_Specifiche_Tecniche_v1.1.pdf#page=4
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html
---
**The checks in this guide are offline or use the authorized TEST channel. They never activate live sending.**

An invoice marked **Delivered** in the [RF19 exercise](/docs/en/guides/forfettario/) went through the OpenFatture simulator. The app did not deliver an XML file to an external system. An SdICoop interoperability test is a separate operator activity. No external credentials are needed for the local checks below.

## Choose a test

| Test | What it covers | What remains to prove |
| --- | --- | --- |
| Local file checks | Schemas, reference hashes, selected business rules and expected fixture results | External registries, taxpayer authority and acceptance |
| [API pilot](/docs/en/api/quickstart/) | Customer, draft, numbering, XML, queued attempt and simulated receipts | A real channel, its uptime and receipt processing |
| Direct SdICoop TEST | An operator tool and a separate receiver for test files and notifications | Authorized exchange, matching portal evidence and end-to-end reconciliation |
| Provider | A provider’s own contract and test environment | Connector, mapping, reconciliation and authorization for each company |
| SMTS bulk services | Local request drafts and reference contracts | Signed requests, delegation, remote polling, retrieval and handling of archives |

The [Revenue Agency’s overview](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html) explains delivery through SdI. The [SdICoop transmission overview](https://www.fatturapa.gov.it/export/fatturazione/sdi/ws/trasmissione/v1.1/SDICoop_trasmissione_v1.1.pdf#page=5) and [bulk services overview](https://www.fatturapa.gov.it/export/documenti/Servizi_Massivi_Specifiche_Tecniche_v1.1.pdf#page=4) describe different service families. These introductory references do not determine the version for a new accreditation. Confirm the current kit and procedures with the [official portal](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html) and your [channel operator](/docs/en/guides/self-hosting-and-sdi/).

## Run the offline checks

Use a repository checkout with Node.js 22.12 or newer, npm and Python 3.12. The installation steps may fetch dependencies. Use a fresh checkout and a private virtual environment. The checks use local fixtures.

```sh
npm ci --ignore-scripts
npm run deps:install-scripts -- --rebuild
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r scripts/sdi-requirements.txt
npm run sdi:check
npm run test:integration
npm run fatturapa:oracle
```

| Command | Success condition |
| --- | --- |
| `sdi:check` | The offline JSON report shows `status` equal to `pass`. Look for individual skipped or failed checks. |
| `test:integration` | The Python tests finish with `OK`, including the exporter and negative fixtures. Check for skipped tests if lxml is missing. |
| `fatturapa:oracle` | Each schema verdict agrees with the manifest, including files that are expected to fail. |

To check one included sample run the following command from the project root.

```sh
python3 -B scripts/sdi-preflight.py --xml tests/integration/fixtures/draft-invoice-synthetic.xml --schema invoice
```

The historical reference schema is only one part of the full suite. See `packages/fatturapa/test/fixtures/manifest.json` for the versioned cases. The additional option `--require-sandbox-ready` checks whether the complete external workflow is ready. Exit code 2 is expected while those prerequisites are missing, even if all local checks pass.

## Exercise notifications locally

Use a new invoice for each test. In the [invoice API guide](/docs/en/api/invoices/) compare a simulated delivery (`RC`), non-delivery (`MC`), rejection (`NS`) and provider failure (`TF`). For a delayed notification wait for `submitted`, trigger the receipt once, then inspect the invoice and its attempts. Verify all of the following.

- The XML includes the test marker and agrees with the approved document total.
- The first POST queues a single attempt. Polling reads the current state without creating another attempt.
- Correction after rejection keeps the invoice ID, number and date and records another attempt.
- An unexpected result or operator alarm stops automatic retries. Changing the customer’s identifier to force a receipt invalidates the test.
- A second company cannot read the first company’s records. A read-only user cannot change them.

## Running the SdICoop interoperability tests

A channel operator checks the assigned portal cases and evidence before any external traffic. The original November deployment record is historical. The repository records a replacement test peer in the December kit. Neither record certifies the current service. Keep the current operator decision, availability, trust and revocation evidence with the deployment record.

1. Verify the legal entity, authority to act, receiving and sending directions, approved TEST endpoints and current test plan. Separate TEST data, signing identities and production credentials.
2. Check the receiver independently. The business API accepts JSON. The separate SOAP receiver puts incoming test artifacts into quarantine. A successful health check alone cannot establish that an invoice and its notification arrived.
3. For each assigned case reconcile the attempt, file reference, timestamp, receipt and portal status. Depending on the plan, cases may include `WSR01` for reception, `WST02` for delivery, `WST04` for non-delivery and `WST01` for rejection. Treat an uncertain response as pending until reconciled.
4. Record the evidence and gaps. Do not copy private keys, signed links, real taxpayer details or credentials into tickets. The repository’s `docs/sdi-interoperability.md` contains the operator appendix. `infra/SDI-TEST-GATEWAY.md` covers the receiver.

Keep production disabled until the responsible parties have separately verified accreditation, customer and channel bindings, duplicate handling, recovery, monitoring, accounting reconciliation and legal archiving. A local check or a successful TEST exchange cannot establish those conditions.
