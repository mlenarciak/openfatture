# SdICoop receiving gateway

The default receiver accepts **TEST callbacks only**. A separate service can use production mode behind the verified ALB with its own leaf pins, bucket, key and queue. The gateway never sends invoices or chooses a tenant. See the [production runbook](../../infra/SDI-PRODUCTION.md).

It implements the provider-facing SOAP 1.1 operations from the official RicezioneFatture v1.0 and TrasmissioneFatture v1.1 WSDLs referenced by the SdICoop 3.3 manuals. Exact downloaded files, official URLs, retrieval date and SHA-256 hashes are in [references/sources.json](references/sources.json). Source files remain unchanged; tests verify their hashes. The same directory pins `SdIRiceviFile_v1.0.wsdl` and its `TrasmissioneTypes_v1.0.xsd` for the operator's TEST sender (`npm run sdi:test-send`, in `scripts/`); the gateway never calls SdI and its image does not contain the sender.

## Endpoints and acknowledgement

| POST endpoint | WSDL operation | Body element | Success |
| --- | --- | --- | --- |
| `/test/RicezioneFatture` | `RiceviFatture` | `fileSdIConMetadati` in reception types namespace | SOAP `rispostaRiceviFatture`, unqualified `Esito=ER01` |
| `/test/RicezioneFatture` | `NotificaDecorrenzaTermini` | `fileSdI` in reception types namespace | HTTP 202, empty body (one-way) |
| `/test/TrasmissioneFatture` | `RicevutaConsegna` | `ricevutaConsegna` | HTTP 202, empty body |
| `/test/TrasmissioneFatture` | `NotificaMancataConsegna` | `notificaMancataConsegna` | HTTP 202, empty body |
| `/test/TrasmissioneFatture` | `NotificaScarto` | `notificaScarto` | HTTP 202, empty body |
| `/test/TrasmissioneFatture` | `NotificaEsito` | `notificaEsito` | HTTP 202, empty body |
| `/test/TrasmissioneFatture` | `NotificaDecorrenzaTermini` | `notificaDecorrenzaTermini` | HTTP 202, empty body |
| `/test/TrasmissioneFatture` | `AttestazioneTrasmissioneFattura` | `attestazioneTrasmissioneFattura` | HTTP 202, empty body |

All transmission elements use the transmission types namespace. Each operation requires its exact official SOAPAction. Reception's invoice action ends in `RiceviFattureSdI`; it is not constructed from the operation name. Child fields are unqualified, as the pinned XSDs require. Exact field order, cardinality, scalar constraints, namespaces and actions are validated in the transport contract.

`ER01` means the valid test delivery has been **durably taken into custody**. It is returned only after raw wire bytes, decoded attachment bytes, and a final completion manifest have been stored successfully. It does not attest to invoice fiscal validity, signature validity, legal conservation, or processing by the application.

Each service accepts exactly its environment's URLs. On a production task the table above uses `/prod/` in place of `/test/`. HTTP 200 on the internal `GET /health` requires at least one active production pin. The receipt consumer only reconciles the supported B2B subset. All other authenticated operations remain quarantined for review.

## Deployment

The full-size deployment uses an ALB HTTPS listener in **mTLS VERIFY** mode and a dedicated Fargate task. The task security group must allow port 8080 **only from the ALB security group**, and the task has no public application ingress. The ALB terminates TLS and injects its verified client leaf certificate. The application accepts that header only when `SDI_PROXY_MODE=alb`, rejects duplicate or concatenated certificates, checks the leaf's exact SHA-256 pin (and that pin's optional `notAfter`), and independently checks its validity dates.

A direct public HTTP deployment with `SDI_PROXY_MODE=alb` would let callers forge the header. Never use this mode outside the restricted ALB VERIFY architecture. Pinning is an additional check; it does not replace the listener's trust-chain verification. Our own server/client certificates do not authenticate an incoming SdI peer. Use the SdI TEST peer identity obtained and verified through the accreditation kit; keep its expiry and rotation under review. The rotation procedure is in the [gateway runbook](../../infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin).

| Variable | Purpose |
| --- | --- |
| `SDI_PROVIDER_CONTEXT` | Fixed server-side provider/channel slug, 1–80 letters, digits, `_` or `-` |
| `SDI_TEST_PEER_SHA256` | Comma-separated approved SdI TEST leaf fingerprints, at most 4, so a rotation can overlap the old and the new leaf. Each entry is 64 hex characters (any case, optional `:` separators), optionally followed by `@YYYY-MM-DDTHH:MM:SSZ`; after that UTC instant the entry no longer authorizes its certificate. A malformed list (empty entry, fifth entry, repeated fingerprint, other format) stops the process at boot, and the Lambda adapter at init; an empty or unset value blocks all deliveries. At boot the receiver logs one `sdi.peer_pins` JSON line (entry and active counts, expired positions, never a fingerprint), at `error` level when no entry is active |
| `SDI_ENVIRONMENT` | `test` by default. `prod` requires ALB authentication and forbids TEST pins |
| `SDI_PROD_PEER_SHA256` | Production leaf pins with their UTC deadlines, supplied only on the production task |
| `SDI_RECEIPT_QUEUE` | Queue for decoded production deliveries. Each message contains one v2 manifest key |
| `SDI_ARTIFACTS_BUCKET` | Dedicated private S3 inbox for this environment |
| `SDI_KMS_KEY_ID` | Required customer-managed KMS key for every object write |
| `SDI_PROXY_MODE` | `alb` for the restricted ALB VERIFY deployment; other values cannot authenticate forwarded certificates |
| `SDI_MAX_CONCURRENT` | Bounded simultaneous deliveries; default 4, allowed 1–16; size memory for the chosen value |
| `PORT` | Internal HTTP port, default 8080 |

Build the container from the monorepo root with `apps/sdi-gateway/Dockerfile`. Both build and runtime use an immutable digest of the official Node 24 image. Runtime uses the unprivileged `node` user, a bundled application, and no filesystem writes; a read-only root filesystem is supported. No certificates, keys, credentials, document data, or unrelated application source are copied into the runtime image.

The optional Lambda adapter uses only API Gateway's `requestContext.authentication.clientCert`, never forwarded certificate headers. Its handler is built while the module loads, so a configuration error fails the Lambda init instead of a request. Buffered Lambda invocation events are limited to 6 MB, so this adapter is unsuitable for the full SdI payload range. The ALB/Fargate server is the full-size target.

## Safe parsing and storage

- SOAP 1.1 `text/xml` and MTOM `multipart/related` are supported. A MIME preamble of at most two CRLFs is accepted (RFC 2046), nothing else. MTOM root and content IDs are checked, binary bytes are preserved, and XOP references can point only to included MIME parts. Remote references, duplicate IDs, missing or unused attachments, malformed framing, and excessive parts are rejected.
- The receiver supports up to 5 MiB for the invoice/archive/notification file, 1 MiB for metadata, and 12 MiB for the complete wire body. These are explicit bounded receiver limits; invoice/archive bytes are never decompressed or executed. HTTP content encoding is restricted to identity.
- SOAP must be UTF-8. DTDs, entity declarations, external entities, unknown entities, extra operations, wrong namespaces, unsupported SOAP headers, invalid base64, and excessive structure are rejected. Primitive constraints and sequences are checked against the pinned transport schemas; this is not a general fiscal XSD validation engine.
- Attachments remain opaque, quarantined bytes. Invoice XML/P7M/ZIP semantics, signatures and fiscal XSD validation must be performed by a separate controlled processor. The gateway never extracts an archive or parses a stored invoice as executable content.
- Artifact keys use `test/<server-provider-context>/<service>/<operation>/<semantic-digest>/...`. Caller company headers, body identifiers and filenames never select a tenant or storage namespace. Filenames are metadata, not path components.
- Every S3 write uses `If-None-Match: *`, a content checksum and SSE-KMS. The raw request key includes the wire digest; decoded attachment keys include their content digests. Retries with a different MIME boundary preserve an additional raw representation and reuse the same semantic completion marker.
- The manifest is written last. An incomplete storage operation returns a SOAP server fault, never `ER01` or one-way success. Retries can complete a partial upload. The S3 role needs only `PutObject` under this server-owned test prefix and the required narrowly scoped KMS permissions; no production bucket access or object reads are needed.

The TEST manifest explicitly records quarantine. In production the v2 manifest under `prod/<context>/` records the peer digest, timestamp and attachment identities. After storing it, the task enqueues its key. A failed enqueue returns a fault, so a replay can complete delivery. The consumer checks the immutable evidence before company routing.

## Production notification headers

After the pinned peer check, `/prod/TrasmissioneFatture` can skip optional, namespace-qualified metadata as described in [SOAP 1.1 §4.2](https://www.w3.org/TR/2000/NOTE-SOAP-20000508/). Each entry must be flat. The receiver accepts up to eight entries and eight attributes per entry. A text or attribute value may occupy up to 8,192 UTF-8 bytes. The aggregate budget for names, local namespace declarations, values and decoded text is 32 KiB. An explicit `mustUnderstand` has to be qualified by the SOAP 1.1 envelope namespace and equal to `0`. Other attributes must be unqualified.

On this endpoint, `WSCorIDSOAPHeader` uses either `http://www.wilytech.com/` or `http://www.ca.com/apm`. Both namespaces are reserved for this exact block. It requires a single unqualified `CorID` alongside any optional flag, with no children or non-whitespace text. A trace never substitutes for the signed receipt.

**Italiano.** Per le notifiche di produzione, il blocco `WSCorIDSOAPHeader` può usare uno dei due namespace esatti indicati sopra. Il valore `CorID` serve solo al tracciamento. La firma della ricevuta e il collegamento al file inviato vengono verificati separatamente.

The receiver refuses processing directives, routing, security and attachment blocks, nested data and reserved envelope or operation names. The HTTP action and single matching WSDL body determine the operation. Only the encrypted wire copy keeps the metadata. Retries with different traces keep one manifest identity. Decoded notifications get HTTP 202 after storage and queue handoff. Unreadable ones follow the recovery procedure below. TEST and `RicezioneFatture` keep the single tracing exception documented below.

**Italiano.** Su `/prod/TrasmissioneFatture`, dopo il controllo del certificato, il ricevitore può ignorare i metadati facoltativi senza elementi annidati. Rifiuta direttive obbligatorie, istruzioni di instradamento e blocchi di sicurezza. La traccia resta nella sola copia cifrata del messaggio originale. Una ripetizione con una traccia diversa conserva la stessa identità della ricevuta. Per le notifiche decodificate, la risposta HTTP 202 segue il salvataggio e l’accodamento. Per TEST e `RicezioneFatture` resta la sola eccezione di tracciamento descritta sotto.

## Production intake and held notices

Both production endpoints save each complete, authenticated POST before decoding. The 12 MiB limit, exact route, HTTP framing, mTLS verification and current leaf pin still apply. The private, versioned KMS inbox uses a server-selected prefix of `prod/<context>/intake/<service>/`.

| Object below that prefix | Contents |
| --- | --- |
| `raw/<wire-sha256>.bin` | Exact request body, including MTOM boundaries. Identical bodies share an object. |
| `arrivals/<UTC-day>/<arrival-sha256>.json` | Arrival time, channel, service, peer digest, wire digest, length, duplicate-header flag and any Content-Type, SOAPAction or Content-Encoding needed for decoding. |
| `held/<UTC-day>/<arrival-sha256>.json` | A durable review record for a decoding failure, with the arrival digest and a fixed error category. |

A decoded message follows the original attachment, v2 manifest and queue path. Older raw copies stay in their original location. If decoding fails, the receiver writes the review record and emits `sdi.prod_fault` for the existing alarm. On the one-way `TrasmissioneFatture` endpoint, an empty HTTP 202 confirms custody once all three writes have succeeded. On `RicezioneFatture` the caller gets an error and can retry. An unreadable invoice never gets `ER01`. A failed write or failed queue handoff returns a server fault.

A held arrival cannot select a company, reach the fiscal queue or change an invoice. Inspect it using the [recovery runbook](../../infra/SDI-PRODUCTION.md#recovery). Keep raw data and HTTP metadata in the restricted inbox.

**Italiano.** Il ricevitore salva il messaggio originale dopo aver verificato il mittente e prima di interpretare la busta SOAP. Se la decodifica fallisce, conserva il messaggio per la verifica e attiva un allarme. Per le notifiche su `TrasmissioneFatture`, HTTP 202 conferma la presa in carico. Lo stato della fattura resta invariato finché manca una ricevuta verificata. Per una fattura in ingresso il ricevitore restituisce un errore e lo SdI può riprovare.

## Diagnosing a TEST notification

The receiver accepts one optional `WSCorIDSOAPHeader` in the exact `http://www.wilytech.com/` namespace. Its only attribute is an unqualified `CorID` of at most 8,192 UTF-8 bytes. The block must have no children or non-whitespace text. It cannot change routing or receipt identity. A raw wire copy can contain the trace inside the encrypted TEST inbox. The manifest and logs omit it. This is a compatibility case from a [published SdI notification example](https://forum.italia.it/t/notifica-scarto/3906?page=3).

For HTTP 500, correlate the load balancer's connection and access times with `sdi.test_fault` in the receiver logs. The event reports a fixed category, such as `soap_header` or `receipt_storage`. Check the completed manifest, SdI ID, original filename, receipt codes and portal **Avanzamento** before counting an interoperability test as passed. A successful upload alone does not establish receipt. Do not send a duplicate while checking **Flussi**.

**Italiano.** Il ricevitore accetta un solo blocco facoltativo di tracciamento `WSCorIDSOAPHeader` con il solo attributo `CorID`. Il tracciamento non determina il destinatario né l’identità della ricevuta. In caso di HTTP 500, confrontare gli orari del bilanciatore con la categoria di `sdi.test_fault` nei log. Controllare il manifest completo, l’identificativo SdI, il nome del file, i codici di scarto e l’esito in **Avanzamento**. Verificare **Flussi** prima di un nuovo invio.

## Verification

```bash
npm run typecheck -w @openfatture/sdi-gateway
npm run test -w @openfatture/sdi-gateway
npm run build -w @openfatture/sdi-gateway
```

Tests use invented XML and two explicitly synthetic public peer certificates whose private keys were discarded. They cover all eight operations, official source hashes, full-size inline/MTOM deliveries, binary integrity, duplicate retries, partial failures, namespace/entity/XML attacks, payload limits, pinned peer dates, overlapping pins with `notAfter` bounds, boot-time rejection of a malformed pin list, restricted ALB and API Gateway identity paths, and SSE-KMS conditional writes. These offline checks do not constitute SdI interoperability testing or successful accreditation.
