---
title: 'Before testing the SdI integration'
description: "What a company must prepare before an SdI test, the go/no-go decision, the blockers still open and the offline checks you can run today."
banner:
  content: "<strong><span lang='it'>Da aggiornare</span> (to be updated).</strong> This checklist was migrated as it was from the repository. Its go/no-go decision is dated 12 November 2026."
migrated_from: docs/sdi-integration-testing.md
fiscal: true
last_reviewed: 2026-11-12
sources:
  - https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v3.x/Istruzioni-per-il-servizio-SDICoop-Trasmissione-versione3.3.pdf
  - https://www.fatturapa.gov.it/export/documenti/ws/ricezione/v3.x/Istruzioni-per-il-servizio-SDICoop-Ricezione-versione3.3.pdf
  - https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf
  - https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/
  - https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop
  - https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/
  - https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl
---
**Decision on 12 November 2026: GO for offline checks; NO-GO for outgoing invoice submission, SMTS remote operations or fiscal production traffic.** OpenFatture never calls the Fatture in Cloud API ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)); migration from Fatture in Cloud is file-based only. A separate **incoming TEST receiver is implemented and deployed** in the reviewed operator environment. Register/review its test EPRs through the authorized accreditation operator, review the revocation gap, then coordinate the prescribed incoming SdI test. Interoperability is **not performed**; deployment is not channel accreditation, taxpayer authorization or fiscal correctness. Since December 2026 an operator command sends **TEST** files for the SdICoop interoperability tests ([below](#running-the-sdicoop-interoperability-tests)); production and fiscal sends stay NO-GO.

This guide tells the company administrator what to prepare and gives developers a test plan. Nobody needs to share SPID credentials, private keys, signing PINs or provider tokens in a support conversation. Keep those in the operator's approved credential system. Portal steps are based on current public documentation; private portal screens and this company's accreditation were not inspected.

## Choose the integration you intend to test

| Route | What happens | What OpenFatture currently implements |
| --- | --- | --- |
| Direct SdICoop invoice transmission | Your accredited channel sends invoice files to SdI and receives asynchronous notifications | Draft XML export, a deployed incoming TEST notification gateway and an operator command that sends TEST files ([`npm run sdi:test-send`](#running-the-sdicoop-interoperability-tests)); no sender in the application and no end-to-end business reconciliation |
| Direct SdICoop invoice reception | SdI calls your accredited receiving endpoint with invoice files and metadata | Incoming TEST SOAP/MTOM gateway deployed with mTLS TEST-CA verification and exact peer pinning; authenticated SdI delivery and interoperability not yet evidenced; no business import pipeline |
| SMTS mass services over SdICoop | An enabled provider submits signed requests, polls results and downloads archives; amended bollo list B is a separate transmission flow | Local request records with `awaiting_configuration`; no signed request or remote operation |
| An accredited provider's API | Your connector creates/maps provider documents, verifies them and synchronizes results | No provider connector yet. Fatture in Cloud is not a provider route: OpenFatture never calls its API (ADR-0012) |

A normal invoice send is **not** `inoltroRichiesta`. That operation belongs to SMTS. Likewise, `trasmissioneElenchi` concerns amended stamp-duty lists, not transmission of ordinary invoices. SdI quadratura/reinoltro is another set of services. The [SMTS documentation](https://www.agenziaentrate.gov.it/portale/servizi-massivi-sdicoop) and [SdICoop manuals](https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/) describe separate contracts.

## What the company must do

### If using an accredited provider

1. Choose the actual provider and confirm its company account, API permissions, plan and supported test workflow. A provider's accredited channel does not give OpenFatture an API connector automatically.
2. Identify the legal taxpayer, its Partita IVA and the person authorized to grant the provider access. Confirm that the provider company ID maps to the same taxpayer; it is different from an OpenFatture company ID or a Cognito user ID.
3. Authorize the integration with the required provider scopes and company permissions. A server-wide token must not become a shared credential for unrelated tenants.
4. Agree a non-fiscal test boundary with the provider, using its documented simulation or test option. Do not treat an omitted or false test flag as a harmless test.
5. For receiving invoices, obtain the provider's seven-character code and register it for the taxpayer in Fatture e Corrispettivi. Coordinate the cutover and reception test. Registration changes a real delivery preference; do not change it just to run an offline test.

A provider connector must create the provider document through the provider's supported APIs and retain the provider's identifiers before verification or simulation. Historical XML import is not a sending route. Fatture in Cloud is not one of these providers: its API Acceptable Use Policy forbids building a competing product on it, so OpenFatture never calls the Fatture in Cloud API ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)). A company moving from Fatture in Cloud brings its history as files (the Fatture in Cloud ZIP export, SdI XML and p7m files) and switches its recipient code.

### If operating a direct SdI channel

1. Confirm the company's Entratel/Fisconline registration and the authorized Gestore/Incaricato. In the Agenzia reserved area, the Gestore can enable **Accreditamento e gestione dei canali trasmissivi** under **Il tuo Profilo → Incarichi → Gestisci incarichi come gestore → Gestisci Servizi**. See [SA guide v2.0](https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf).
2. Select the correct taxpayer in [Sistema di Accreditamento](https://accreditamento.fatturapa.gov.it/). Appoint the agreement contact and technical operators. Record whether the WS channel is for sending, receiving or both.
3. Have IT implement the interfaces, register callback endpoints and obtain/manage channel certificates through the current CSR workflow. Agree exact test endpoints and trust material with the accreditation system. Never infer a test hostname from a production hostname.
4. Run the prescribed interoperability cases. The official process may use six-character PA test codes and PA notification cases even for an eventual B2B channel. These are channel tests, not proof that every fiscal case in the app is correct.
5. After successful tests, review/accept the service agreement and request production activation. Request a seven-character B2B recipient code for an activated receiving channel, then register the taxpayer's receiving address separately. A sending-only WS channel cannot obtain a receiving code; SFTP accreditation is bidirectional. [Current accreditation process](https://www.fatturapa.gov.it/it/SistemaAccreditamento/processo-per-nuovo-accreditamento/).

For SMTS, additionally verify the intended services and enable the provider for each taxpayer under **Fatture e Corrispettivi → Consultazione → Censimento canali per forniture massive**. Obtain the relevant intermediary delegation where needed. Arrange qualified signing by the taxpayer or delegated intermediary. An application membership, channel certificate and portal delegation establish different permissions.

## Credentials and endpoints IT must distinguish

| Item | Purpose | Required evidence before a connected test |
| --- | --- | --- |
| Cognito login and app membership | Access to this company's OpenFatture records | Correct user subject, company and role; cross-company requests denied |
| Provider API credential | Access to provider resources | Explicit local company ↔ provider company ↔ VAT mapping, valid scopes, lifecycle and revocation |
| SdICoop client identity and trust chain | Certificate-authenticated transport to SdI/SMTS | Test activation, certificate/key match, expiry/revocation/renewal, approved endpoint and TLS settings |
| Public receiving/callback service | Allows SdI to deliver files and notifications | Registered reachable HTTPS SOAP endpoint; validates the authorized peer and persists before acknowledging |
| SMTS qualified signature | Signs the request in the capacity of taxpayer or delegate | Correct signer, qualified certificate and delegation, accepted CAdES/XAdES profile; independent of TLS identity |
| Public web TLS certificate | Protects the browser site | Valid DNS and server certificate; this alone is not channel accreditation or request signing |

For invoice transmission, `SdIRiceviFile` is exposed by SdI; the transmitter exposes `TrasmissioneFatture` for messages. For receiving, the recipient exposes `RicezioneFatture`; `SdIRiceviNotifica` handles the PA-specific response path. Current channel rules specify TLS 1.2 and SOAP attachments/MTOM with certificate-based authentication. [Transmission manual v3.3](https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v3.x/Istruzioni-per-il-servizio-SDICoop-Trasmissione-versione3.3.pdf), [reception manual v3.3](https://www.fatturapa.gov.it/export/documenti/ws/ricezione/v3.x/Istruzioni-per-il-servizio-SDICoop-Ricezione-versione3.3.pdf), [channel rules v1.8.4](https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf).

The deployed `/api/*` routes require a Cognito token and accept business JSON; they are not these SOAP endpoints. The separate incoming TEST gateway uses its own mTLS TEST-CA verification, exact approved peer pin, bounded SOAP/MTOM parsing and fixed server-owned storage context. Do not disable authentication across the business API to make callbacks reachable, and do not trust an inbound `X-Company-Id` header to route fiscal data. The gateway quarantines test artifacts; it does not assign fiscal invoices to an application company.

## Certificate and test endpoint preparation update

**Operator update, 12 November 2026:** channel client/server certificates have been supplied, and local certificate/key matches, validity, extended TLS purposes, CA self-signatures and certificate chains have been checked. Operator identities chain to the supplied production CA, while the incoming SdI TEST peer must validate exclusively against the supplied TEST CA. The server identity is now installed on the dedicated incoming TEST service; the verified outgoing client identity is not in use yet: the operator's TEST sender ([`npm run sdi:test-send`](#running-the-sdicoop-interoperability-tests)) has not been run. Installation, revocation and interoperability remain separate checks.

| Gate | Evidence and current status |
| --- | --- |
| Certificate inventory and key match | Certificates received; local key matches, validity and required TLS purposes checked. Certificate common names, validity dates and protected installation references belong in the operator's restricted inventory. No certificate or private-key material is published in this guide or repository. |
| Certificate installation | Server identity installed for the deployed incoming TEST service; its TLS chain and hostname were verified. The outgoing client identity is verified but not loaded into an active sender. The browser site's certificate and channel identity serve different endpoints and purposes. |
| Approved peer trust | Offline chain, identity and TLS-client purpose checks passed. The deployed listener trusts only the incoming TEST CA and the gateway requires the exact approved peer pin. Anonymous connections and the operator's own client certificate were rejected. No actual authenticated SdI handshake has been demonstrated. **No CRL is installed**; review and implement the approved revocation policy before relying on connected-test evidence. |
| Test callback endpoints | Incoming TEST gateway deployment completed on **12 November 2026 at 17:17:51 UTC**, with one healthy service task. Receiving and notification EPRs at `/test/RicezioneFatture` and `/test/TrasmissioneFatture` are published. Obtain the full configured HTTPS origin from the restricted operator-readiness view and confirm those exact EPRs with the accreditation operator. |
| Interoperability | **Not performed.** There is no actual authenticated SdI handshake, acknowledgement or stored SdI delivery yet. A separate synthetic diagnostic confirmed that the deployed task role can perform an encrypted conditional write and reject its duplicate; it did not exercise the SOAP receiver. Offline gateway tests cover storage-before-acknowledgement, but they do not prove those results in the deployed channel. A healthy task or TLS rejection is not an interoperability pass. |
| Production | Disabled and not activated. The corresponding `/prod/RicezioneFatture` and `/prod/TrasmissioneFatture` names are not permission to receive or send production traffic. Production activation remains a separate recorded decision. |

**Incoming TEST peer renewal:** the reviewed kit's incoming SdI TEST peer certificate expires on **5 December 2026 at 10:24:02 UTC**, approximately 23 days after this review. This is a different certificate from the operator's client/server identities and from the remote SdI server certificate. Obtain the updated incoming TEST peer from the official accreditation material before that deadline, verify its TEST chain, identity, purpose and fingerprint, then update the authorized pin and the approved CRL/revocation configuration. Do not bypass TLS or certificate checks to keep an expired test peer working. The [gateway runbook](https://github.com/mlenarciak/openfatture/blob/main/infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin) describes the rotation with overlapping old and new pins. This deadline does not establish any production activation status.

**Next operator steps:** confirm the published HTTPS origin and these two EPRs in the restricted readiness view, record/register them in the authorized accreditation workflow, and review the missing CRL/revocation controls. Coordinate the actual incoming TEST case with the Agenzia. Capture the authenticated peer, acknowledgement and durable test-inbox evidence before recording the case outcome. Keep receiving invoices (`RicezioneFatture`) distinct from receiving transmission notifications (`TrasmissioneFatture`). No local probe using the operator's own client identity can impersonate the incoming SdI TEST peer. No production channel has been enabled, and the operator's TEST sender has not been run.

The application's operator-readiness view is intended only for an administrator of the tenant assigned to that channel. Other tenants and the public demonstration must not receive the operator certificate identities, issued-certificate validity dates or private storage references. The shared SdI TEST-peer renewal deadline above is public operational guidance. The public demo remains simulated and browser-local. This guide deliberately describes the workflow without publishing the operator's certificate common names or certificate files.

## Implementation blockers to close

These findings come from the current [API](https://github.com/mlenarciak/openfatture/blob/main/apps/api/src/app.ts), [XML exporter](https://github.com/mlenarciak/openfatture/blob/main/apps/api/src/xml.ts), [domain contracts](https://github.com/mlenarciak/openfatture/blob/main/packages/domain/src/legacy.ts) and infrastructure. They are implementation findings, not statements that the Agenzia has rejected a test.

- ☐ **Define and implement the selected adapter.** An isolated incoming TEST gateway is implemented and deployed. It safely parses the pinned SOAP/MTOM transport, enforces the configured peer boundary and quarantines test artifacts. The application has no invoice SOAP sender (the operator's TEST command sends test files only), complete notification-to-business-state processor, SMTS worker or provider document connector. The business API's outbox foundations remain unused for fiscal sending; the gateway has a separate private TEST inbox.
- ☐ **Freeze the fiscal document.** Keep immutable seller/buyer data, numbering/series, document version, approved XML bytes, hash, transmission filename and unique sending progressive. The current export downloads `DRAFT-<id>.xml`; that filename is intentionally not a transmission contract. Current draft numbering and `/issue` do not establish legal issuance.
- ☐ **Enforce fiscal validation before enqueueing.** The exporter supports ordinary domestic `FPR12`, `TD01` and `TD04`; quotes correctly fail export. Current field limits are application limits, not all XSD limits: for example, business names allow 160 characters while the invoice schema's denomination is shorter. Address limits, XML control characters, taxpayer validity, routing, dates and totals need validation against the selected profile and business rules.
- ☐ **Model supported tax cases explicitly.** Only positive taxable VAT rates 4/5/10/22 are modeled. No zero-rate/Natura, reverse charge, withholding, pension funds, split payment, foreign counterparties, PA-specific fields or simplified invoices are implemented. Do not silently approximate these cases. Ordinary private-invoice signing rules differ from PA and SMTS: qualified signing of every SMTS request is not a reason to assume every B2B invoice must be signed. [B2B rules v1.9.1](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1).
- ☐ **Separate business, transport and payment states.** `/issue` changes `draft` to local `ready`. `paid` is a local payment result. Neither proves SdI acceptance or delivery. Add transmission attempt/unknown result, accepted-by-transport, rejected, delivered, unavailable-for-delivery and applicable PA events separately; preserve raw receipts and their provenance.
- ☐ **Make submission recovery safe.** Atomically persist the immutable snapshot and outbox intent; assign tenant-scoped idempotency and correlation identifiers; reconcile an ambiguous timeout before retrying a send. Payment idempotency and aggregate optimistic concurrency already exist. The incoming TEST gateway also deduplicates deliveries with semantic/wire hashes and conditional object writes, but outgoing submission recovery and business reconciliation remain unimplemented. Current company aggregates have a 350 KB ceiling and are unsuitable for bulk invoice/archive storage.
- ☐ **Bind legal authority to each operation.** Map local company, taxpayer VAT/CF, provider/channel, receiving code and signer/delegation evidence. Scope all jobs, archive IDs, webhook subscriptions and receipt lookups to that mapping. Test expired/revoked/mismatched authorization and quarantine unresolvable inbound documents.
- ☐ **Complete trusted ingestion and business reconciliation.** The incoming TEST gateway implements peer restrictions, bounded transport parsing, duplicate handling and quarantined storage; it does not perform fiscal validation or update company invoice states. Complete the controlled processing, taxpayer mapping and late/out-of-order receipt reconciliation. Other provider routes still need their own verified notification token and parsing boundary; subscription verification, expiry and re-fetch of authoritative resource state also require implementation.
- ☐ **Complete SMTS policy and signing.** Current jobs contain only type/date fields; there is no inner payload, signed wrapper, service-specific options, qualified signer, provider request ID or result list. The generic dates cannot select emission, reception or v1.5 SdI acceptance-date semantics. `receipt_download` currently denotes a local corrispettivi request, not SdI delivery receipts. Stamp-duty downloads and modified list-B submission need separate contracts.
- ☐ **Agree conservation and operations.** Define the preservation service, responsibility and evidence, access/audit retention, recovery and escalation. S3 versioning and database backups do not implement compliant conservation.

## Test phases and acceptance evidence

Existing tests provide an application baseline. Rows marked **missing** describe tests to build before connecting the adapter; they have not passed merely because they appear here.

| Phase | Test and expected result | Current evidence / gate |
| --- | --- | --- |
| 0 · offline provenance | Bundled sources match SHA256/length; WSDL operations match the selected SMTS service | `scripts/sdi-preflight.py`; executable now |
| 0 · XML structure | Compile exact invoice/SMTS schemas without network; validate synthetic invoice and inner request; reject unsafe XML, wrong namespaces and broken payloads | `tests/integration/test_sdi_preflight.py`; structural checks only |
| 0 · application | Draft → local readiness → payment; quote XML denied; errors retain draft marker; company/role isolation; idempotent payment replay | `apps/api/test/api.test.ts`, `apps/api/test/store.test.ts`, `packages/domain/test/calculations.test.ts` |
| 0 · fiscal edge cases | TD01/TD04 with mixed VAT, quantity rounding, long/illegal fields, routing codes, fiscal numbering and totals; unsupported tax profiles fail before sending | Partial arithmetic/application coverage; complete business-rule suite **missing** |
| 1 · incoming gateway fixtures | Exact pinned SOAP/MTOM operations, 5 MiB files, bounded payloads, unsafe XML rejection, durable writes before ACK and idempotent retry | `apps/sdi-gateway/test/gateway.test.ts` and `adapters.test.ts`; synthetic offline fixtures, not an authenticated AWS delivery |
| 1 · outbound/provider adapter | Provider JSON or outgoing SOAP, correlation, 401/403, throttling, ambiguous timeout and late/out-of-order responses | Operator TEST sender: `scripts/test/sdi-test-*.test.ts` (envelope, answers, mutual-TLS mock, production refusal, journal) and `tests/integration/test_sdi_test_sender.py` (official XSDs). Provider adapter and recovery fixtures **missing** |
| 1 · recovery/isolation | Crash after intent/before send/after remote acceptance; replay and taxpayer isolation | Incoming TEST partial-write/retry and server-owned context covered offline; outgoing fiscal outbox and company reconciliation tests **missing** |
| 2 · incoming TEST deployment | Publish the isolated receiver; verify server TLS and reject unauthorized callers | Deployed at 17:17:51 UTC; one healthy task; server chain/hostname verified; anonymous and own-client connections rejected; TEST CA plus exact pin configured; **no CRL installed** |
| 2 · incoming TEST interoperability | Register/review exact EPRs, review revocation controls, then perform the prescribed authenticated incoming SdI cases | **Next scoped step, not a pass:** portal registration and real SdI TEST handshake/ACK/stored delivery evidence pending; interoperability `not_performed`; the operator TEST sender is ready offline, nothing sent yet |
| 2 · provider simulation | Map the provider company/document, create/verify through provider APIs, then explicitly use the provider's documented simulation option; record IDs without fiscal delivery | **NO-GO now**; provider adapter and approved provider account needed |
| 2 · SMTS | Verify signed wrapper plus inner input, authorized taxpayer, provider ID, asynchronous status, empty/error/multi-archive result and informed viewing action | **NO-GO now**; confirm available test facility and dataset with the accredited provider/Agenzia; a normal SMTS production URL is not a sandbox |
| 3 · controlled live pilot | Separately approved real taxpayer/document, completed prior phases, monitored receipts and reconciliation, conservation handoff and contingency owner | **NO-GO now**; channel test completion does not itself authorize a live fiscal invoice |

A test record should contain the environment, source versions, case ID, code revision, masked taxpayer reference, expected/actual state, immutable payload/receipt hashes, correlation IDs, time and reviewer. Store payloads and certificates in the appropriate protected system, not Git or public screenshots. Record whether a result was simulated, channel-test traffic, or fiscal production traffic.

### SMTS-specific tests and limits

Test `inoltroRichiesta → esitoRichiesta → scaricoFile`, including `ST00` (not available to that provider), `ST01` (processing), `ST02` (rejected) and `ST03` (processed with result list). Test the v1.5 `FattureDataAcc/DataAccoglienza` branch as well as emission/reception dates and the separate list-B transmission/result path. Enforce the published request/poll/download limits and archive deadlines in policy code; the app's maximum 90-day draft window is not the official three-calendar-month rule. Exercise wrong signer/delegation, duplicate request, provider not enabled, no results, multiple archives, corrupt archive, path traversal and excessive decompression.

**Before the first attempt to download an invoice archive**, present and record the authorized viewing decision: the official service records presa visione for documents in that archive on the first download attempt. A failed local save must not cause the app to claim that no viewing occurred. Persist archive identities/checksums and restart safely. [SMTS technical instructions v1.5](https://www.agenziaentrate.gov.it/portale/documents/20143/5748669/Servizi_Massivi_Specifiche_Tecniche_v1.5.pdf/f1734d20-d179-eb0a-7a2d-2ea6a710f1f6?t=1773644778533).

## Run the safe checks now

From the repository root, after `npm ci`, using Python 3.10+:

```sh
python3 scripts/sdi-preflight.py --json
python3 -B -m unittest discover -s tests/integration -p 'test_*.py' -v
npm run fatturapa:oracle
```

`npm run fatturapa:oracle` checks every fixture of `packages/fatturapa` (the golden renders, one bad file per SdI code, the RF21 and raw-text schema cases) against XSD 1.2.3 and 1.2.4 with lxml, and fails when a verdict differs from the one its manifest declares, or when lxml is not installed (an oracle that checked nothing never passes). The package's unit tests hold the WebAssembly validator to the same manifest.

The baseline uses Python's standard library for hashes and WSDL inspection. **Actual XSD compilation/validation additionally requires `lxml`.** Use your approved Python environment and `python3 -m pip install -r scripts/sdi-requirements.txt` to install the pinned validator during setup if absent; the checker never installs or downloads anything. Without it, XSD checks are explicitly `not_run`, not passes. Run structural checks on the included fictional fixtures:

```sh
python3 scripts/sdi-preflight.py --xml tests/integration/fixtures/draft-invoice-synthetic.xml --schema invoice
python3 scripts/sdi-preflight.py --xml tests/integration/fixtures/smts-input-valid.xml --schema smts-input
python3 scripts/sdi-preflight.py --require-sandbox-ready --json
```

The final command deliberately exits **2** for the broader sender/SMTS integration-readiness gate. The offline checker does not inspect or attest to the deployed incoming TEST receiver, its portal registration or a real SdI delivery. Other exit codes: **0** means the requested offline checks passed; **1** means an offline check failed. `--xml` and `--schema` must be supplied together. The available profiles distinguish an invoice (`invoice`, the docs copy of 1.2.3, or `fatturapa-1.2.3`, `fatturapa-1.2.4` and `fsm-1.0.3`), the SdI receipts (`receipts-pa-1.1`, `receipts-b2b-1.0`), SMTS inner input and SMTS outer envelope. Validate the inner XML separately before embedding it: checking a wrapper does not validate the base64-decoded inner payload. An envelope's schema permits an optional XML signature; this tool does not verify a signature or waive the service's qualified-signature requirement.

No command above calls AWS, Fatture in Cloud or the Agenzia, reads credentials, signs a request or sends fiscal data. The optional validator rejects DTD/entity-bearing input, limits payload size, disables network access and resolves schema dependencies only from checksum-verified local files. The static invoice is a frozen synthetic example. The integration suite also invokes `scripts/sdi-export-fixture.ts` through the already-installed local TypeScript runner, exercising the actual exporter for TD01, TD04 and mixed-rate/fractional-quantity cases. It confirms that an overlong denomination fails the official schema and quotes are refused. These cases are not proof that all possible exports or fiscal business rules are valid.

## Running the SdICoop interoperability tests

The channel's **Avanzamento** page lists four mandatory tests for a channel that sends and receives B2B invoices. One operator command runs the outgoing side: `npm run sdi:test-send` calls SdI's `SdIRiceviFile` service (operation `RiceviFile`, SOAP 1.1 with MTOM, mutual TLS 1.2). It is an **operator tool for the TEST environment**, not part of the application: the operator's channel stays a TEST reference. PA (B2G) tests are optional and out of scope, because FPA12 invoices are not in version 1.

Each test is one send followed by two checks: what the receiver stored (`npm run sdi:test-inbox`) and the portal's **Avanzamento** page.

- **Ricezione Fattura (WSR01) and Ricevuta consegna (WST02).** Send with `npm run sdi:test-send -- --scenario wst02 --customer-vat <partita IVA> --send`. SdI delivers a correct B2B file for `SOPMOOS` (or `--recipient RNOLNNR` or `QMNKMMQ`) to our `RicezioneFatture`, then sends a ricevuta di consegna. The inbox shows `Fattura ricevuta (WSR01)`, then `RC ricevuta di consegna (WST02)`. Avanzamento shows Ricezione Fattura and Ricevuta consegna as passed.
- **Notifica mancata consegna / impossibilità di recapito (WST04).** Send with `npm run sdi:test-send -- --scenario wst04 --customer-vat <partita IVA> --send`. SdI cannot deliver a correct file for `XS00001`, a code with no channel. The inbox shows `MC impossibilità di recapito (WST04)`. Avanzamento shows Notifica mancata consegna (B2G)/Notifica impossibilità di recapito (B2B, B2C) as passed.
- **Notifica scarto / ricevuta di scarto (WST01).** Send with `npm run sdi:test-send -- --scenario wst01 --send`. SdI rejects a file that passes the XSD but is dated two days ahead. The ricevuta di scarto includes 00403; with the synthetic cessionario it can also list 00305. The inbox shows `NS ricevuta di scarto (WST01)`, and with `--details` its error codes. Avanzamento shows Notifica scarto (B2G)/Ricevuta di scarto (B2B, B2C) as passed.

**The cessionario.** A dry run needs no customer: it uses a synthetic partita IVA, which is never registered. SdI TEST checks that the cessionario's partita IVA exists in the tax registry (00305), so the real send of `wst02` and `wst04` needs `--customer-vat` with the registered partita IVA of an Italian business that agreed to appear in TEST files. The owner gives it at run time; there is no default, and `--send` is refused without it. The tool checks only the format and the check digit, and refuses DLT Viaggi's own number (00471). `--customer-name` sets the denomination (default `Cliente di prova S.r.l.`); FatturaPA text is Latin-1, so the summary shows the name as written in the file. Do not use a public administration: SdI rejects an FPR12 file addressed to one (00399). Prefer a business that has not registered a delivery address with the Agenzia: in production SdI delivers to a registered address whatever code the file carries, and TEST may do the same.

**Before the first send.** The receiver must be running with an active SdI TEST peer pin ([gateway runbook](https://github.com/mlenarciak/openfatture/blob/main/infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)), and its two EPRs must be the ones registered for the channel. It must also run an image that accepts a CRLF before the first MIME boundary, as SdI's Axis2 stack may send: an SdiTest deploy made after this sender was merged (the SdiTest task definition's image tag equals the SdiTest asset hash of `npm run deploy:prod -- plan`). An older receiver would refuse such deliveries, and the tests would fail with nothing wrong on the sending side. On the operator workstation, give the sender three files, as `--cert`, `--key` and `--ca` or as `OPENFATTURE_SDI_CLIENT_CERT`, `OPENFATTURE_SDI_CLIENT_KEY` and `OPENFATTURE_SDI_SERVER_CA`:

- the channel's client certificate (`SDI-<codice fiscale>`, PEM or DER, one certificate, valid today);
- its private key, unencrypted, in a regular file that you own with mode 0600 (never copied into the repository);
- the kit's `caentrate.cer` (PEM inside), the CA that issues SdI's TEST server certificate `testservizi.fatturapa.it`, although the kit's README labels it as the production CA. `CAEntratetest.cer` is a different CA (it verifies SdI's TEST client certificate for the receiver) and is refused here. The tool trusts this one CA only. The file must hold exactly one self-signed CA certificate with the pinned SHA-256 fingerprint below (CA Agenzia delle Entrate, valid until 1 December 2038). A bundle, a leaf or any other CA is refused.

```sh
openssl x509 -in caentrate.cer -noout -fingerprint -sha256
# sha256 Fingerprint=B2:65:7D:27:FB:5B:B1:4C:4E:B3:B5:50:D5:8A:E7:D9:83:3C:DC:08:58:FA:47:01:FE:B5:C4:9C:5F:8E:6F:66
```

The tool checks that the key matches the certificate before anything is sent. It prints the certificate's name and expiry, never a path or key material.

**A clean shell.** The connection uses TLS 1.2 only, as the channel rules prescribe (Specifiche tecniche SdI 1.8.4 §3.1.2), with a fixed cipher list (Node's default, which prefers forward-secret suites) and no proxy, so Node's process-wide TLS settings cannot change it. `--send` refuses to run when one of these is set: `NODE_TLS_REJECT_UNAUTHORIZED`, `OPENSSL_CONF`, `OPENSSL_MODULES`, `NODE_USE_ENV_PROXY`, `SSLKEYLOGFILE`, or a Node option (in `NODE_OPTIONS` or on the command line, with `-` or `_`) among `--tls-keylog`, `--openssl-config`, `--openssl-shared-config`, `--openssl-legacy-provider`, `--use-env-proxy`, `--insecure-http-parser`, `--experimental-config-file`, `--experimental-default-config-file`, `--inspect`, `--inspect-brk` and `--inspect-wait`. It also refuses to run when a TLS key log or the inspector is active in the process, however it was enabled. Unset the cause and run again.

**How a send works.**

1. Without `--send` every command is a dry run. It builds the invoice with the real engine (DLT Viaggi S.r.l. as issuer and transmitter, the test-mode Causale) and validates it against XSD 1.2.3 and 1.2.4 and the SdI checks OpenFatture runs locally. It then allocates a never-used name `IT18689351007_<5 characters>.xml` and prints the call. Correct files are dated yesterday (Rome time), so a workstation clock running ahead of SdI's near midnight cannot turn them into 00403; they must pass. The WST01 file is dated two days ahead and must fail with exactly 00403. The dates must fall within the Italian rule packs (until 31 December 2027); past them the tool refuses and names the limit. `--out <dir>` also writes the file, the SOAP envelope and the call summary as new 0600 files, in a directory of yours that only you can write; it never overwrites a file. Run the dry run first.
2. With `--send` the tool checks the shell, the client certificate, the key and the CA, writes the attempt to its journal, then makes **one** call to `https://testservizi.fatturapa.it/ricevi_file`. Nothing is retried. The host comes from the kit's TEST server certificate (`testservizi.fatturapa.it.cer`) and the path from the address in the official [`SdIRiceviFile_v1.0.wsdl`](https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl). Any other endpoint is refused before a connection opens, and the production host `servizi.fatturapa.it` with an explicit message.
3. Read the outcome. The exit code is 0 for `accepted` (and for a dry run), 1 for any other outcome and 2 when the tool refused before sending anything. The terminal repeats the advice below.
   - `accepted`: SdI answered HTTP 200 with an `IdentificativoSdI` and a `DataOraRicezione`. It took the file; the notification follows within minutes.
   - `refused`: SdI answered `EI01` (empty file), `EI02` (service unavailable: try later, with a new name) or `EI03` (user not enabled: check the channel in the Sistema di Accreditamento).
   - `not_sent`: the connection or the TLS handshake failed (name resolution, server certificate, host name, protocol, or our client certificate refused), so no byte of the request left. Fix the cause and run again.
   - `fault`, `http_error` and `unknown`: a SOAP fault (SdIRiceviFile defines none, so it comes from the SOAP stack or a proxy), an HTTP answer that is not SOAP, no answer, an unreadable HTTP 200, or an `IdentificativoSdI` with a status other than 200. The file may have reached SdI. **Check Flussi in the portal before resending.**
4. Check the receiver: `AWS_PROFILE=dlt npm run sdi:test-inbox -- --details --since <date>` lists what it stored under `test/dlt-viaggi/` (message type, IdentificativoSdI, file names, time; with `--details`, the invoice a receipt answers and its error codes). It only reads. Text from SdI (receipts, faults) is stripped of control characters, and receipt text other than a file name or a short code is masked, before it reaches the terminal. Then open **Avanzamento** in the portal.

**The journal.** Every attempt goes to `~/.local/share/openfatture/sdi-test/journal.jsonl` (under `$XDG_DATA_HOME` when set; `--journal` or `OPENFATTURE_SDI_TEST_JOURNAL` to change it). It must be a regular file that you own with mode 0600, in a directory that you own and only you can write (0700, created so). The tool refuses a link, wider modes or another owner, because whoever can replace the journal can free spent names. Each line is JSON: scenario, file name, SHA-256 and size, recipient code, then the outcome, the SdI identifiers and the TLS peer, protocol and cipher. It never holds keys, paths or invoice XML. A name is spent when its attempt is written, whatever the outcome, because SdI refuses a name sent before (00002). The tool refuses to reuse one, ignoring letter case, and stops at SdI TEST's daily limit of 2,000 files.

**Prepared files.** `--file <invoice.xml>` sends a file you prepared instead of a scenario. It must be 1 byte to 5 MB (5,000,000 bytes, the stricter reading of the channel rules' "5 megabyte") and carry exactly one `CodiceDestinatario`: one of the channel's B2B test codes (`SOPMOOS`, `RNOLNNR`, `QMNKMMQ`), its PA test codes (`VRQQNH`, `VRSPWJ`, `ESORRU`) or `XS00001`. A `PECDestinatario` is refused, so a TEST file never reaches a third party. So is a processing instruction inside the root element, because the local reader cannot see past one ([#35](https://github.com/mlenarciak/openfatture/issues/35)); a `<?xml-stylesheet?>` before the root is fine. These refusals hold even with `--allow-invalid`, which only lets a file that fails local validation through. `--name` picks its name (`IT18689351007_<1 to 5 letters or digits>.xml`, never one already used). `--inline` sends any file as base64 inside the envelope instead of MTOM.

## Reproduce the offline certificate checks

The read-only helper `scripts/sdi-verify-certificates.ts` requires the installed TypeScript runner, Node.js and **OpenSSL 3 or newer**. It reads only the explicitly named certificates and local private keys. It supports single certificates in PEM, DER or raw base64 and unencrypted PEM/DER private keys. It never imports into AWS or a trust store, makes network calls, requests passwords, prints keys or changes the supplied files. Only normalized **public** certificates are written to a private temporary directory, which is removed after verification.

An authorized operator can supply the protected local paths and the independently confirmed expected taxpayer, hostname and incoming TEST peer pin:

```sh
node --import tsx scripts/sdi-verify-certificates.ts --help
node --import tsx scripts/sdi-verify-certificates.ts \
  --client /secure/channel/client.cer --client-key /secure/channel/client.key \
  --server /secure/channel/server.cer --server-key /secure/channel/server.key \
  --production-ca /secure/channel/production-ca.pem \
  --test-ca /secure/channel/test-ca.pem --test-peer /secure/channel/incoming-test-peer.cer \
  --tax-code "$OPENFATTURE_TAX_CODE" --hostname "$OPENFATTURE_CHANNEL_HOSTNAME" \
  --test-peer-sha256 "$OPENFATTURE_TEST_PEER_SHA256"
```

The additional optional `--test-peer-cn` selects an independently approved incoming identity; by default the helper expects `Sistema Interscambio Fattura PA` and the TEST anchor common name `CA Agenzia delle Entrate Test`. `--test-ca-cn` names a different TEST anchor common name, only for a replacement CA reviewed from the kit during a [peer pin rotation](https://github.com/mlenarciak/openfatture/blob/main/infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin). Through npm, pass the options after `--`: `npm run sdi:certificates -- --client …`. Operator client/server chains use the supplied production CA even for interoperability; the incoming TEST peer uses **only** the supplied TEST CA with TLS-client purpose. A production-issued peer with the same common name must fail this test check. Server hostname validation checks DNS SAN first and explicitly permits common-name fallback only when no DNS SAN is present. The client common name must exactly equal `SDI-` followed by the supplied tax code. Private-key matches, distinct client/server SPKI key pairs, explicit EKU, certificate validity, CA status, self-signatures, purpose and selected chains are checked independently. Obtain the roots through the approved official process: checking a supplied self-signed root does not independently establish its portal provenance or public browser/web CA trust.

The JSON report contains public certificate metadata and named pass/fail checks, without private keys, PEM bodies, source paths or raw OpenSSL errors. Keep the report in the restricted operator record because public certificate metadata can still identify the channel operator. The optional pin is compared when supplied; otherwise the computed TEST peer fingerprint is merely recorded, not independently confirmed. Exit **0** means all requested offline checks passed; **1** means verification failed; **2** means the CLI arguments were invalid. Revocation, CRL freshness, endpoint reachability and interoperability are explicitly **not checked**.

The helper does not scan an entire kit directory. An unrelated expired production remote-server certificate is not an input to this incoming TEST peer check and does not justify weakening the test trust policy. Conversely, this helper does not validate that remote production server for a later outbound connection. The maintenance tests in `apps/api/test/sdi-certificates.test.ts` generate only temporary synthetic CA/leaf certificates and keys; no supplied operator certificates or keys are committed as fixtures.

## Source versions and review limits

Reviewed on **12 November 2026**. Agenzia pages that returned 403 in the research browser were retrieved directly over HTTPS. Published versions were read from document contents/current listings, not inferred from old URL labels. The requirements review was followed by receipt and local key matching of operator channel certificates. Offline chain, purpose and distinct-key checks have passed. The incoming TEST gateway is deployed with negative caller tests; actual authenticated SdI delivery, CRL configuration and prescribed interoperability remain pending as recorded above. No qualified signer, taxpayer delegation or provider sending credential has been exercised.

| Contract | Current source reviewed | Repository evidence |
| --- | --- | --- |
| Ordinary invoice XML | XSD **1.2.3** until 10 January 2027 and **1.2.4** from 11 January 2027, on the [FatturaPA format page](https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/) | `packages/fatturapa/references` and checksum manifest |
| B2B process/business rules | [Allegato A **1.9.1**](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1); from 11 January 2027 [Allegato A **1.10**](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_) and [Elenco controlli **2.1**](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) | L1 validator in `packages/fatturapa`, local checks only |
| SdI channel rules | **1.8.4** (listing valid from **15 May 2026**) until 10 January 2027, **1.8.5** from 11 January 2027; Elenco controlli **2.0**, then **2.1** | [Official SdI listing](https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/); channel artifacts are not yet a complete vendored integration bundle |
| Invoice WS interfaces | Transmission/reception manuals **3.3**; separately versioned WSDL/XSD | Receiver/notification WSDL and XSD bytes, and `SdIRiceviFile_v1.0.wsdl` with its `TrasmissioneTypes_v1.0.xsd` (7 December 2026), pinned in `apps/sdi-gateway/references/sources.json` |
| Accreditation | [SA guide **2.0**](https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf) and current portal process | Company/IT steps above |
| SMTS | Technical/format documents and inner input **1.5**, published **16 March 2026**; wrapper/types/WSDL **1.0** | `docs/references/sdicoop/sources.json`; response/archive-specific schemas still need pinning for result ingestion |
| XML signature dependency | W3C XML-signature core schema, original bytes and included license | `docs/references/fatturapa/xmldsig-core-schema.xsd`, manifest and license notice |
| Fatture in Cloud | Not an integration: OpenFatture never calls the Fatture in Cloud API ([ADR-0012](https://github.com/mlenarciak/openfatture/blob/main/docs/adr/0012-no-fatture-in-cloud-api.md)) | None; the read-only company-list adapter was removed. Migration is file-based only |

The invoice schemas were reviewed again on **30 November 2026**: `packages/fatturapa/references` holds XSD 1.2.3 and 1.2.4, VFSM10 1.0.3 and both receipt schemas, and the docs copy of 1.2.3 stays byte-identical. OpenFatture picks the schema by the expected SdI reception date. The L0–L2 validators of `packages/fatturapa` cover the 48 SdI codes that need no Agenzia database (identifiers by checksum only); registry lookups such as 00311, 00312 and 00320–00327 stay with SdI.

The namespace ending `/fatture/v1.2`, the XSD revision `1.2.3`, the B2B specification `1.9.1`, the channel specification `1.8.4` and SMTS `1.5` are different version identifiers. Keep them distinct in test reports. Update the source pins, tests and this decision when the selected adapter and company evidence are available.
