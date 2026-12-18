# SdICoop TEST operator runbook

This is the technical appendix to the [public checklist](../apps/docs/src/content/docs/en/guides/sdi-integration-testing.md). Only an authorized channel operator works with external TEST systems. The RF19 app pilot and its [API examples](../apps/docs/src/content/docs/en/api/quickstart.mdx) require none of these network operations or credentials.

The repository records a replacement test peer in the December kit. Use the [gateway runbook](../infra/SDI-TEST-GATEWAY.md) and current operator evidence for trust, deployment and availability. A kit review or a local XML check alone cannot establish that the receiver is ready. The source table includes the January 2027 revisions. Recheck the official publication dates before external tests.

## Running the SdICoop interoperability tests

The channel's **Avanzamento** page lists four mandatory tests for a channel that sends and receives B2B invoices. One operator command runs the outgoing side: `npm run sdi:test-send` calls SdI's `SdIRiceviFile` service (operation `RiceviFile`, SOAP 1.1 with MTOM, mutual TLS 1.2). It is an **operator tool for the TEST environment**, not part of the application: the operator's channel stays a TEST reference. The [optional PA cases](#optional-fatturapa-tests) use a separate operator command and signed TEST samples.

Each test is one send followed by two checks: what the receiver stored (`npm run sdi:test-inbox`) and the portal's **Avanzamento** page.

- **Ricezione Fattura (WSR01) and Ricevuta consegna (WST02).** Send with `npm run sdi:test-send -- --scenario wst02 --customer-vat <partita IVA> --send`. SdI delivers a correct B2B file for `SOPMOOS` (or `--recipient RNOLNNR` or `QMNKMMQ`) to our `RicezioneFatture`, then sends a ricevuta di consegna. The inbox shows `Fattura ricevuta (WSR01)`, then `RC ricevuta di consegna (WST02)`. Avanzamento shows Ricezione Fattura and Ricevuta consegna as passed.
- **Notifica mancata consegna / impossibilità di recapito (WST04).** Send with `npm run sdi:test-send -- --scenario wst04 --customer-vat <partita IVA> --send`. SdI cannot deliver a correct file for `XS00001`, a code with no channel. The inbox shows `MC impossibilità di recapito (WST04)`. Avanzamento shows Notifica mancata consegna (B2G)/Notifica impossibilità di recapito (B2B, B2C) as passed.
- **Notifica scarto / ricevuta di scarto (WST01).** Send with `npm run sdi:test-send -- --scenario wst01 --send`. SdI rejects a file that passes the XSD but is dated two days ahead. The ricevuta di scarto includes 00403; with the synthetic cessionario it can also list 00305. The inbox shows `NS ricevuta di scarto (WST01)`, and with `--details` its error codes. Avanzamento shows Notifica scarto (B2G)/Ricevuta di scarto (B2B, B2C) as passed.

**The cessionario.** A dry run needs no customer: it uses a synthetic partita IVA, which is never registered. SdI TEST checks that the cessionario's partita IVA exists in the tax registry (00305), so the real send of `wst02` and `wst04` needs `--customer-vat` with the registered partita IVA of an Italian business that agreed to appear in TEST files. The owner gives it at run time; there is no default, and `--send` is refused without it. The tool checks only the format and the check digit, and refuses DLT Viaggi's own number (00471). `--customer-name` sets the denomination (default `Cliente di prova S.r.l.`); FatturaPA text is Latin-1, so the summary shows the name as written in the file. Do not use a public administration: SdI rejects an FPR12 file addressed to one (00399). Prefer a business that has not registered a delivery address with the Agenzia: in production SdI delivers to a registered address whatever code the file carries, and TEST may do the same.

**Before the first send.** The receiver must be running with an active SdI TEST peer pin ([gateway runbook](../infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)), and its two EPRs must be the ones registered for the channel. It must also run an image that accepts a CRLF before the first MIME boundary, as SdI's Axis2 stack may send: an SdiTest deploy made after this sender was merged (the SdiTest task definition's image tag equals the SdiTest asset hash of `npm run deploy:prod -- plan`). An older receiver would refuse such deliveries, and the tests would fail with nothing wrong on the sending side. On the operator workstation, give the sender three files, as `--cert`, `--key` and `--ca` or as `OPENFATTURE_SDI_CLIENT_CERT`, `OPENFATTURE_SDI_CLIENT_KEY` and `OPENFATTURE_SDI_SERVER_CA`:

- the channel's client certificate (`SDI-<codice fiscale>`, PEM or DER, one certificate, valid today);
- its private key, unencrypted, in a regular file that you own with mode 0600 (never copied into the repository);
- the kit's `caentrate.cer` (PEM inside), the CA that issues SdI's TEST server certificate `testservizi.fatturapa.it`, although the kit's README labels it as the production CA. `CAEntratetest.cer` is a different CA (it verifies SdI's TEST client certificate for the receiver) and is refused here. The tool trusts this one CA only. The file must hold exactly one self-signed CA certificate with the pinned SHA-256 fingerprint below (CA Agenzia delle Entrate, valid until 1 December 2038). A bundle, a leaf or any other CA is refused.

```sh
openssl x509 -in caentrate.cer -noout -fingerprint -sha256
# sha256 Fingerprint=B2:65:7D:27:FB:5B:B1:4C:4E:B3:B5:50:D5:8A:E7:D9:83:3C:DC:08:58:FA:47:01:FE:B5:C4:9C:5F:8E:6F:66
```

The tool checks that the key matches the certificate before anything is sent. It prints the certificate's name and expiry, never a path or key material.

**A clean shell.** The connection uses TLS 1.2 only, as the channel rules prescribe (Specifiche tecniche SdI 1.8.4 §3.1.2), with a fixed cipher list (Node's default, which prefers forward-secret suites) and no proxy, so Node's process-wide TLS settings cannot change it. `--send` refuses to run when one of these is set: `NODE_TLS_REJECT_UNAUTHORIZED`, `OPENSSL_CONF`, `OPENSSL_MODULES`, `NODE_USE_ENV_PROXY`, `SSLKEYLOGFILE`, or a Node option (in `NODE_OPTIONS` or on the command line, with `-` or `_`) among `--tls-keylog`, `--openssl-config`, `--openssl-shared-config`, `--openssl-legacy-provider`, `--use-env-proxy`, `--insecure-http-parser`, `--experimental-config-file`, `--experimental-default-config-file`, `--inspect`, `--inspect-brk` and `--inspect-wait`. It also refuses to run when a TLS key log or the inspector is active in the process, however it was enabled. Unset the cause and run again.

**How a B2B scenario or `--file` send works.**

1. Without `--send` every command is a dry run. It builds the invoice with the real engine (DLT Viaggi S.r.l. as issuer and transmitter, the test-mode Causale) and validates it against XSD 1.2.3 and 1.2.4 and the SdI checks OpenFatture runs locally. It then allocates a never-used name `IT18689351007_<5 characters>.xml` and prints the call. Correct files are dated yesterday (Rome time), so a workstation clock running ahead of SdI's near midnight cannot turn them into 00403; they must pass. The WST01 file is dated two days ahead and must fail with exactly 00403. The dates must fall within the Italian rule packs (until 31 December 2027); past them the tool refuses and names the limit. `--out <dir>` also writes the file, the SOAP envelope and the call summary as new 0600 files, in a directory of yours that only you can write; it never overwrites a file. Run the dry run first.
2. With `--send` the tool checks the shell, the client certificate, the key and the CA, writes the attempt to its journal, then makes **one** call to `https://testservizi.fatturapa.it/ricevi_file`. Nothing is retried. The host comes from the kit's TEST server certificate (`testservizi.fatturapa.it.cer`) and the path from the address in the official [`SdIRiceviFile_v1.0.wsdl`](https://www.fatturapa.gov.it/export/documenti/ws/trasmissione/v1.0/SdIRiceviFile_v1.0.wsdl). The invoice command rejects any other endpoint before opening a connection. It explicitly rejects the production host `servizi.fatturapa.it`.
3. Read the outcome. The exit code is 0 for `accepted` (and for a dry run), 1 for any other outcome and 2 when the tool refused before sending anything. The terminal repeats the advice below.
   - `accepted`: SdI answered HTTP 200 with an `IdentificativoSdI` and a `DataOraRicezione`. It took the file; the notification follows within minutes.
   - `refused`: SdI answered `EI01` (empty file), `EI02` (service unavailable: try later, with a new name) or `EI03` (user not enabled: check the channel in the Sistema di Accreditamento).
   - `not_sent`: the connection or the TLS handshake failed (name resolution, server certificate, host name, protocol, or our client certificate refused), so no byte of the request left. Fix the cause and run again.
   - `fault`, `http_error` and `unknown`: a SOAP fault (SdIRiceviFile defines none, so it comes from the SOAP stack or a proxy), an HTTP answer that is not SOAP, no answer, an unreadable HTTP 200, or an `IdentificativoSdI` with a status other than 200. The file may have reached SdI. **Check Flussi in the portal before resending.**
4. Check the receiver: `AWS_PROFILE=dlt npm run sdi:test-inbox -- --details --since <date>` lists what it stored under `test/dlt-viaggi/` (message type, IdentificativoSdI, file names, time; with `--details`, the invoice a receipt answers and its error codes). It only reads. Text from SdI (receipts, faults) is stripped of control characters, and receipt text other than a file name or a short code is masked, before it reaches the terminal. Then open **Avanzamento** in the portal.

**The journal.** Every attempt goes to `~/.local/share/openfatture/sdi-test/journal.jsonl` (under `$XDG_DATA_HOME` when set; `--journal` or `OPENFATTURE_SDI_TEST_JOURNAL` to change it). It must be a regular file that you own with mode 0600, in a directory that you own and only you can write (0700, created so). The tool refuses a link, wider modes or another owner, because whoever can replace the journal can free spent names. Each line is JSON: scenario, file name, SHA-256 and size, recipient code, then the outcome, the SdI identifiers and the TLS peer, protocol and cipher. It never holds keys, paths or invoice XML. A name is spent when its attempt is written, whatever the outcome, because SdI refuses a name sent before (00002). The tool refuses to reuse one, ignoring letter case, and stops at SdI TEST's daily limit of 2,000 files.

**Prepared files.** `--file <invoice.xml>` sends a file you prepared instead of a scenario. It must be 1 byte to 5 MB (5,000,000 bytes, the stricter reading of the channel rules' "5 megabyte") and carry exactly one `CodiceDestinatario`: one of the channel's B2B test codes (`SOPMOOS`, `RNOLNNR`, `QMNKMMQ`), its PA test codes (`VRQQNH`, `VRSPWJ`, `ESORRU`) or `XS00001`. A `PECDestinatario` is refused, so a TEST file never reaches a third party. So is a processing instruction inside the root element, because the local reader cannot see past one ([#35](https://github.com/mlenarciak/openfatture/issues/35)); a `<?xml-stylesheet?>` before the root is fine. These refusals hold even with `--allow-invalid`, which only lets a file that fails local validation through. `--name` picks its name (`IT18689351007_<1 to 5 letters or digits>.xml`, never one already used). `--inline` sends any file as base64 inside the envelope instead of MTOM.

## Optional FatturaPA tests

Run these six **Ulteriori test per FatturaPA** rows only on an authorized SdICoop TEST channel. The kit’s `piano_test_interoperabilita_SDICoop.pdf`, pages 1–4, describes the corresponding WST and WSR cases. Complete them before requesting production if you want to test the PA flow. The kit says the optional tests close at that transition. The application still has no live PA invoicing path.

The command `npm run sdi:test-send -- pa --help` uses three signed files. Each file has a different purpose. Check the current fictitious PA routes in the portal before preparing the set. Stop if the assignments differ from those below.

| Portal row | File and action | Expected evidence |
| --- | --- | --- |
| Notifica di esito da PA | PA2 · valid whole-file response | SdI accepts `EC01` and returns `ES01` |
| Notifica di Scarto esito a PA | PA2 · send the deliberately invalid outcome **first** (WSR02) | `ES00` with a synchronous `ScartoEsitoCommittente` containing `EN00` |
| Notifica Decorrenza Termini a PA | PA3 · give no outcome (WST03) | `DT-PA` at `RicezioneFatture` |
| Notifica esito a Operatore Economico | PA2 · after the valid outcome (WST02) | `NE` at `TrasmissioneFatture` |
| Notifica Decorrenza Termini a Operatore Economico | PA3 · give no outcome (WST03) | `DT-OE` at `TrasmissioneFatture` |
| Attestazione avvenuta trasmissione | PA4 · no-channel simulation (WST04) | `MC` followed by `AT` with the signed original inside a ZIP |

### Prepare and sign

This procedure uses the channel operator’s own identity on both sides of three synthetic TD27 examples. The operator’s code builds FPA12 XML with a visible TEST marker, no PEC and no payment instructions. PA2 uses `VRQQNH`, PA3 uses `VRSPWJ` and PA4 uses `XS0000`. The last code has six characters. The seven-character B2B route `XS00001` exercises the B2B non-delivery case.

```sh
# Use a new directory outside the repository. Keep the same private journal throughout.
npm run sdi:test-send -- pa --prepare "$HOME/sdi-pa-test"
```

Have an authorized signer review each original and use a qualified **attached CAdES** signature with signing time. Retain the exact names with `.p7m` appended. Sign each file separately. Keep the signing device and its secrets with the signer. See the [channel rules, sections 2.1 and 2.2](https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf#page=8). A TLS channel certificate authenticates the connection. An unsigned FPA12 can receive error `00102` after an HTTP 200.

The PA command accepts one attached DER `.xml.p7m` with one signer. It uses OpenSSL 3 to verify integrity and the CAdES signing-certificate binding, checks for a signed `signingTime`, then reconstructs the expected sample and compares every byte. This local check does not establish a signer’s legal authority, qualified status or revocation status. Verify those independently. The operator tool does not sign files, accept arbitrary XML, or support XAdES-signed invoices. Never submit the samples outside TEST.

### Send and correlate

Use the same TEST transport credentials and clean shell described above. Set `SIGNED` to one of the returned files, beginning with PA3 or PA4. Dry-run each one before adding `--send`. Run the pair once per file. Keep each returned identifier.

```sh
npm run sdi:test-send -- pa --signed "$SIGNED"
npm run sdi:test-send -- pa --signed "$SIGNED" --send
AWS_PROFILE=dlt npm run sdi:test-send -- pa --id "$SDI_ID"
```

The last command reads the fixed TEST inbox through the AWS CLI. It matches a successful TEST journal entry to the manifest, file names, digests and schemas. The two delivered files must each show both invoice metadata (`MT`) and a delivery receipt (`RC`). For PA2, wait for both before sending either response. The command rechecks the delivered `.p7m` against the signed sample before each response. The PA3 and PA4 cases are read-only after submission. Their final notifications can arrive later. Never use the portal’s notification simulator on PA3.

```sh
# PA2 only. Inspect each dry run and its response before continuing.
export AWS_PROFILE=dlt
npm run sdi:test-send -- pa --id "$PA2_ID" --outcome invalid
npm run sdi:test-send -- pa --id "$PA2_ID" --outcome invalid --send
# Continue only after ES00 and EN00 for this same PA2 transmission.
npm run sdi:test-send -- pa --id "$PA2_ID" --outcome accept
npm run sdi:test-send -- pa --id "$PA2_ID" --outcome accept --send
npm run sdi:test-send -- pa --id "$PA2_ID"
```

The [SdICoop reception manual, section 1.4](https://www.fatturapa.gov.it/export/documenti/ws/ricezione/v3.x/Istruzioni-per-il-servizio-SDICoop-Ricezione-versione3.3.pdf#page=10) and the [pinned WSDL](../apps/sdi-gateway/references/SdIRiceviNotifica_v1.0.wsdl) define the second SOAP operation. Only the PA response command posts to `https://testservizi.fatturapa.it/ricevi_notifica`. WSR02 sends a well-formed response with the single invalid enumeration `EC00`. Its expected rejection is **synchronous**. The private file `pa-<ID>-invalid-SE.xml` next to the journal contains the response attachment. A missing file or a changed digest blocks the second response. The following `EC01` covers the single invoice in the file. The valid response and both deadline notifications are independent pieces of evidence.

A call spends its file name before the network request. No operation retries. If `ES02`, a fault, an unexpected outcome or an unconfirmed response occurs, stop and inspect **Flussi** before considering a fresh sample. A pending notification alone never justifies resending. The PA4 reader uses Python 3 to check the bounded two-member archive in memory and matches both the enclosed original and `HashFileOriginale` against the signed submission.

The JSON report separates `received`, `pending`, `unexpected` and `errors`. An `unconfirmed-invalid` or `unconfirmed-accept` entry requires checking **Flussi**, even if a result is also pending. Verify receipt signatures independently with the TEST authority. Inspect **Test di interoperabilità → Avanzamento** for all six results. The command always reports `portal: unverified` and never requests activation.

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

The additional optional `--test-peer-cn` selects an independently approved incoming identity; by default the helper expects `Sistema Interscambio Fattura PA` and the TEST anchor common name `CA Agenzia delle Entrate Test`. `--test-ca-cn` names a different TEST anchor common name, only for a replacement CA reviewed from the kit during a [peer pin rotation](../infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin). Through npm, pass the options after `--`: `npm run sdi:certificates -- --client …`. Operator client/server chains use the supplied production CA even for interoperability; the incoming TEST peer uses **only** the supplied TEST CA with TLS-client purpose. A production-issued peer with the same common name must fail this test check. Server hostname validation checks DNS SAN first and explicitly permits common-name fallback only when no DNS SAN is present. The client common name must exactly equal `SDI-` followed by the supplied tax code. Private-key matches, distinct client/server SPKI key pairs, explicit EKU, certificate validity, CA status, self-signatures, purpose and selected chains are checked independently. Obtain the roots through the approved official process: checking a supplied self-signed root does not independently establish its portal provenance or public browser/web CA trust.

The JSON report contains public certificate metadata and named pass/fail checks, without private keys, PEM bodies, source paths or raw OpenSSL errors. Keep the report in the restricted operator record because public certificate metadata can still identify the channel operator. The optional pin is compared when supplied; otherwise the computed TEST peer fingerprint is merely recorded, not independently confirmed. Exit **0** means all requested offline checks passed; **1** means verification failed; **2** means the CLI arguments were invalid. Revocation, CRL freshness, endpoint reachability and interoperability are explicitly **not checked**.

The helper does not scan an entire kit directory. An unrelated expired production remote-server certificate is not an input to this incoming TEST peer check and does not justify weakening the test trust policy. Conversely, this helper does not validate that remote production server for a later outbound connection. The maintenance tests in `apps/api/test/sdi-certificates.test.ts` generate only temporary synthetic CA/leaf certificates and keys; no supplied operator certificates or keys are committed as fixtures.

## Source versions and review limits

First reviewed on **12 November 2026**. The invoice format, controls and SdI documents were rechecked on **18 December 2026**. Agenzia pages that returned 403 in the research browser were retrieved directly over HTTPS. Published versions were read from document contents/current listings, not inferred from old URL labels. The requirements review was followed by receipt and local key matching of operator channel certificates. Offline chain, purpose and distinct-key checks have passed. At the November review, authenticated delivery and interoperability were pending. The current operator journal, quarantined receipts and Avanzamento hold the evidence for later exchanges. An offline review cannot establish the current CRL, signer, delegation or production status.

| Contract | Current source reviewed | Repository evidence |
| --- | --- | --- |
| Ordinary invoice XML | XSD **1.2.3** until 10 January 2027 and **1.2.4** from 11 January 2027, on the [FatturaPA format page](https://www.fatturapa.gov.it/it/norme-e-regole/documentazione-fattura-elettronica/formato-fatturapa/) | `packages/fatturapa/references` and checksum manifest |
| Simplified invoice XML | 1.0.2 through 10 January 2027 and 1.0.3 from 11 January 2027 as announced by [FatturaPA](https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/) | Standalone XML validation, including windows spanning both dates |
| B2B process/business rules | [Allegato A **1.9.1**](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1); from 11 January 2027 [Allegato A **1.10**](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_) and [Elenco controlli **2.1**](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) | L1 validator in `packages/fatturapa`, local checks only |
| SdI channel rules | **1.8.4** (listing valid from **15 May 2026**) until 10 January 2027, **1.8.5** from 11 January 2027; Elenco controlli **2.0**, then **2.1** | [Official SdI listing](https://www.fatturapa.gov.it/it/norme-e-regole/DocumentazioneSDI/); channel artifacts are not yet a complete vendored integration bundle |
| Invoice WS interfaces | Transmission/reception manuals **3.3**; separately versioned WSDL/XSD | Receiver and notification contracts, including `SdIRiceviFile_v1.0.wsdl` (7 December 2026) and `SdIRiceviNotifica_v1.0.wsdl` (18 December 2026), pinned in `apps/sdi-gateway/references/sources.json` |
| Accreditation | [SA guide **2.0**](https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf) and current portal process | Company/IT steps above |
| SMTS | Technical/format documents and inner input **1.5**, published **16 March 2026**; wrapper/types/WSDL **1.0** | `docs/references/sdicoop/sources.json`; response/archive-specific schemas still need pinning for result ingestion |
| XML signature dependency | W3C XML-signature core schema, original bytes and included license | `docs/references/fatturapa/xmldsig-core-schema.xsd`, manifest and license notice |
| Fatture in Cloud | Not an integration: OpenFatture never calls the Fatture in Cloud API ([ADR-0012](adr/0012-no-fatture-in-cloud-api.md)) | None; the read-only company-list adapter was removed. Migration is file-based only |

On **18 December 2026** FatturaPA 1.4 and 1.5, the ordinary and simplified XSDs, control lists 2.0 and 2.1, SdI 1.8.4 and 1.8.5 and Allegato A 1.9.1 and 1.10 were checked against the download hashes. `packages/fatturapa/references` holds XSD 1.2.3 and 1.2.4, VFSM10 1.0.2 and 1.0.3 and both receipt schemas, and the docs copy of 1.2.3 stays byte-identical. OpenFatture validates against each schema that can apply during the channel’s reception window. The L0–L2 validators of `packages/fatturapa` cover the 48 SdI codes that need no Agenzia database (identifiers by checksum only); registry lookups such as 00311, 00312 and 00320–00327 stay with SdI.

The namespace ending `/fatture/v1.2`, the XSD revision `1.2.3`, the B2B specification `1.9.1`, the channel specification `1.8.4` and SMTS `1.5` are different version identifiers. Keep them distinct in test reports. Update the source pins, tests and this decision when the selected adapter and company evidence are available.
