# SdI TEST gateway operations

This optional stack receives **test traffic only**. It does not transmit invoices, assign a recipient code, activate a production channel, process quarantined receipts into a company ledger, or provide digital preservation. `sdiGateway` defaults to `false`; a new normal application creates no always-on receiver. Turning the flag off later omits the gateway from future synthesis; CDK does not delete an already deployed stack, so its costs continue until deliberate cleanup. The operator metadata shown by the application is a separate configuration and must describe the actual deployment state.

## Deployment record — 12 November 2026

`Openfatture-prod-SdiTest` reached `CREATE_COMPLETE` at **17:17:51 UTC**. One Fargate task is running, its rollout completed, and its ALB target on port 8080 is healthy. Both TEST EPRs below are published. Live inspection confirmed HTTPS 443 with mTLS VERIFY, the active TEST trust store, expired-client rejection, the exact two POST routes, the 403 production/default rule, ALB-only task ingress and no NAT gateway.

The server certificate chain and `sdi.openfatture.com` hostname validate against the reviewed issuing CA. Anonymous TLS and the issued OpenFatture client certificate are rejected before an HTTP response. The deployed container digest is `sha256:67cb36a76d4f0a57a33b416cee6323d90648a34af443dcea777f66223f274c28`; it matches the reviewed frozen assembly's content-tagged ECR image. No invoice or receipt artifacts were created by these checks. No authorized live SdI peer handshake, ACK, fiscal send or receipt-storage write has been performed; interoperability remains **not performed**.

One isolated ECS diagnostic task subsequently used that same reviewed image and task role to put a **120-byte synthetic marker** under `test/dlt-viaggi/diagnostics/storage-f28d48ca-190d-4968-8d12-8a20dbb6d3ae.json`. The SSE-KMS conditional PUT returned 200; repeating the identical conditional PUT returned 412 `PreconditionFailed`. Read-only metadata inspection confirmed the exact inbox KMS key and SHA256 `b6e02b1d5febf75ac26bff4d96662f5e1ddd8a83e11d5b149cc932417f693bd8`. The diagnostic task stopped with exit code 0. This verifies actual S3/KMS access and conditional-write behavior; it is **not a SOAP exchange or SdI ACK** and did not change the running receiver, trust or peer pin.

During review, IAM principal simulation returned an inherited region-SCP denial. Read-only Organizations inspection established that this deployment account is the management account; [SCPs do not restrict its roles](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html). The actual same-role diagnostic write succeeded. No organization, IAM or bucket policies were broadened to resolve the simulator result.

The reviewed deployment uses regional server certificate `arn:aws:acm:eu-south-1:509581811464:certificate/3c4ef5e2-2edb-4755-94a4-a361c57a5055`, CA bucket `openfatture-prod-data-artifacts82dd59a1-sfgvyr7v8iwc`, key `sdi/test/trust/CAEntratetest.pem`, version `.DYupDvuWmH9ptSjll9RAK04mUqUq7GG`, and provider context `dlt-viaggi`. The inbox is `openfatture-prod-sditest-inboxa8e05dc3-ibbvxzjmzzqn`. These are resource identifiers and public trust metadata; private certificate keys are not in the repository or container.

## Trust and certificate prerequisites

Use the official SdI test kit supplied by the channel operator. The verified kit received on 12 November 2026 contains separate trust material for the incoming SdI TEST caller and the issued OpenFatture certificates:

| Purpose | Required material |
| --- | --- |
| Server identity on `sdi.openfatture.com` | Issued server certificate, its matching private key, and the `caentrate.pem` issuer chain, imported into ACM in **eu-south-1**. The private key stays outside Git, build contexts, environment variables and the container. |
| Authenticate incoming TEST calls | A PEM trust bundle containing **only `CAEntratetest.pem`**, from the verified kit, in an existing private versioned S3 bucket. Pin its exact object version. |
| Authorize the incoming peer | Exact SHA256 of the kit's **SdI TEST client leaf certificate**, checked against the TEST CA and current validity. This is different from the issued OpenFatture client certificate. |
| Future outgoing calls | The issued OpenFatture client certificate and its matching separate key. The receiver does not load or use this key. |

The verified SdI TEST client leaf fingerprint is `61d7b06c3abbac6ebe6163461705208ea1478581cb66e09a11a1a6c4220a0bbb`. It expires **5 December 2026 at 10:24:02 UTC**. Obtain the replacement through the official channel and review both chain and fingerprint before rotation, as described in [Rotating the SdI TEST peer pin](#rotating-the-sdi-test-peer-pin); the application rejects an expired certificate. Do not broaden the trust bundle to production roots or pin the OpenFatture client certificate to bypass a failed test.

The kit did not supply a usable reviewed CRL. No revocation list is installed: ALB checks the configured CA chain and certificate validity, and the receiver checks the exact peer fingerprint and validity. This is not a claim of revocation checking. A future CRL must come from the verified issuer and be reviewed, version-pinned and deliberately added to the trust store.

For the CA bundle, preserve PEM certificate contents, remove blank lines, and include no keys or leaf certificates. The existing retained application artifacts bucket can hold this **public CA material** under `sdi/test/trust/CAEntratetest.pem` with explicit per-object `AES256` encryption. This does not change the bucket's default KMS encryption or any invoice object's encryption. Capture the S3 `VersionId` and a local SHA256 when uploading; do not use `null` or rely on the latest object version. Existing bucket policies and deployment permissions must allow the reviewed trust-store import without public access. Do not put CA artifacts in a disposable build-assets lifecycle.

ACM does not renew an imported private-CA certificate automatically. Track the server/client certificate expiry and repeat the verified import procedure before expiry. This listener uses the SdI-issued server certificate; a normal browser may report its private issuer as untrusted. The website's public ACM certificate and CloudFront configuration remain separate.

## Architecture and limits

`Openfatture-prod-SdiTest` creates a dedicated two-AZ VPC, public ALB, one Fargate task (0.25 vCPU / 512 MiB), private KMS-encrypted versioned inbox, logs, and the `sdi.openfatture.com` A alias. It imports the existing Route 53 zone, ACM server certificate and versioned CA object; it does not alter the existing DLT network, company data stack or protected business API.

The only listener is HTTPS 443 with mTLS **VERIFY**, TLS 1.2/1.3 and expired-client-certificate rejection. Only POST requests to the exact two TEST paths reach the receiver. All other paths and methods receive 403. The target group's `/health` check is internal; it confirms a running test receiver, not fiscal readiness.

The task has a public IP for outbound HTTPS to S3, ECR and CloudWatch, avoiding a NAT gateway. Its security group permits port 8080 **only from the ALB security group**. Client certificate headers have meaning only behind this ALB boundary. The application authorizes the ALB-provided leaf certificate before buffering the SOAP body. Containers run as uid 1000 with a read-only root filesystem and no ECS Exec access.

The receiver accepts up to 12 MiB on the wire, a 5 MiB decoded invoice attachment and 1 MiB metadata, with four simultaneous requests by default. This accommodates the base64/MIME envelope without the Lambda synchronous event limit. API Gateway plus buffered Lambda was rejected because its 6 MB event limit also includes JSON/base64 overhead. Full-size handling is covered by the gateway tests; a successful real SdI exchange still requires interoperability testing.

The task can put objects only under `test/<providerContext>/*`, with the exact SSE-KMS key. KMS use is restricted to S3 and that object prefix. It cannot read the ledger, send fiscal traffic, read secrets or fetch inbox objects. Raw wire bodies, decoded attachments and a final manifest are durable before the ACK. Conditional creates and content digests make retries idempotent; a manifest marks a complete quarantined receipt. Retained versioned S3 is operational storage, **not compliant preservation or WORM retention**.

ALB access/connection logs retain 90 days in a separate private SSE-S3 bucket; application logs retain 30 days. ALB logs do not contain request bodies, but connection logs contain certificate metadata and client IP addresses; restrict operator access accordingly. No log publishing/alert channel is configured automatically.

CDK publishes the container under a content-derived tag in the existing bootstrap ECR repository, which was verified to use `IMMUTABLE` tags. ECS resolves the tag to a digest with version consistency enabled. The image build excludes local environment files, issued certificates, keys, Git metadata and infrastructure build output. Review the asset manifest before publishing; the runtime image contains only the bundled receiver and Node runtime.

## Synthesis, review and deployment

Production plans and deploys of this stack go only through `npm run deploy:prod` (see the [deploy profile](README.md#production-deploy-profile-and-preflight)). [`infra/deploy/prod.context.json`](deploy/prod.context.json) carries the complete production context (stage, demo and tenant flags, domain trio) and the gateway context: `sdiGateway=true`, `sdiServerCertificateArn`, `sdiTruststoreBucketName`, `sdiTruststoreKey=sdi/test/trust/CAEntratetest.pem`, `sdiTruststoreVersion`, `sdiTestPeerSha256` (the [peer pin list](#the-peer-pin-list)) and `sdiProviderContext=dlt-viaggi`, plus [`sdiReceiverDesiredCount`](#receiver-desired-count) (`"1"`; 1 when absent). Those are the reviewed resource identifiers recorded above; the tests use deliberately fictional identifiers that must never be deployed. Do not run `cdk synth`, `cdk diff` or `cdk deploy` against production by hand: a hand-typed `stage=prod` synthesis is refused, and the tool's preflight, frozen assembly and approval checks would be skipped.

The optional application metadata requires both `sdiOperatorTenantId=dlt-viaggi` (in the profile) and the readiness file, supplied as `OPENFATTURE_SDI_READINESS_FILE=/absolute/private/path/operator-readiness.json` and never committed. The file must satisfy `sdiOperatorReadinessSchema` in `packages/domain/src/index.ts`, contain only public metadata, and be at most 16 KiB. It must never contain PEM, credentials or private key paths. Strict parsing rejects unknown fields and production enablement. The profile keeps both values on every application deployment, and the deploy tooling requires the variable, so the operator metadata cannot be dropped by omission. Stored company membership is still required to see that company's readiness; setting metadata does not provision a company or grant access.

```bash
npm run typecheck --workspace @openfatture/infra
npm run test --workspace @openfatture/infra
export AWS_PROFILE=dlt OPENFATTURE_SDI_READINESS_FILE=/absolute/private/path/operator-readiness.json
npm run deploy:prod -- plan --stacks SdiTest
```

Check the frozen assembly in `infra/cdk.out/prod` and the saved `diff.txt`. Existing data resources must remain unchanged; readiness metadata changes belong only to the existing API Lambda environment, in the App stack. Verify CA object provenance/version, server certificate hostname/chain/private-key match, peer fingerprint/current expiry and the absence of private material in the staged Docker asset (`infra/cdk.out/prod/asset.*`). Synthesis does not validate the remote CA object's contents or actual ACM status. SdiTest changes always need the owner's approval of the saved diff.

Only after that review does the owner deploy the same frozen assembly, from `origin/main` and at an interactive terminal: `npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>`. The tool has no `--hotswap` or `--express`. Under the hood it runs `cdk deploy Openfatture-prod-SdiTest --app infra/cdk.out/prod --exclusively --method change-set --require-approval broadening`, which creates billable resources and publishes the reviewed container. No code in this guide registers the EPR in the SdI portal or activates a production channel.

The two outputs to enter in the **test** channel configuration, after deployment and negative TLS checks, are:

| Output | EPR |
| --- | --- |
| `SdiTestReceiveEpr` | `https://sdi.openfatture.com/test/RicezioneFatture` |
| `SdiTestNotificationEpr` | `https://sdi.openfatture.com/test/TrasmissioneFatture` |

Publication is established when the stack reaches `CREATE_COMPLETE`/`UPDATE_COMPLETE`, the receiver target is healthy, DNS resolves, and the server chain/hostname and negative client-authentication checks pass. At that point the endpoint can be marked `deployed` while interoperability remains `not_performed`: an authorized SdI TEST peer handshake and positive live ACK still require the portal test process. There is no public HTTP fallback, port 80 redirect, WSDL route or fiscal production route.

## Verification and rotation

1. Check CloudFormation and ECS stability, ALB target health, pinned CA version and deployed image digest. Confirm the task ENI security group has no CIDR-based ingress and the ALB's only public port is 443.
2. Confirm missing certificates and the issued OpenFatture client certificate fail the incoming TLS handshake. Validate the server chain/hostname using its separate issuing CA. The kit supplies the SdI TEST caller's **public certificate, not its private key**: a positive live mTLS exchange must be triggered by the actual SdI TEST environment through the portal/interoperability process. Do not request the SdI-owned private key, add the OpenFatture client to the incoming trust/pins for a probe, disable TLS verification, or substitute a production invoice. Local positive fixtures prove parser/storage behavior without claiming an authorized live SdI exchange.
3. Check valid TEST SOAP, wrong namespace/operation, malformed base64/MIME, full-size attachment, over-limit attachment, repeat delivery and S3 failure cases against [the integration matrix](../docs/sdi-integration-testing.md). A storage failure must never return a success ACK.
4. Inspect the isolated test prefix for complete manifests and attachment hashes. Quarantine is intentional: no tenant invoice status or payment should change. Production path probes must return 403 for an otherwise authenticated TLS peer.
5. Before **5 December 2026 at 10:24:02 UTC**, rotate the SdI TEST peer pin with an overlap, as described in [Rotating the SdI TEST peer pin](#rotating-the-sdi-test-peer-pin). In the same profile change, add `<sha256>=<notAfter>` for the new leaf to `sdiTestPeerNotAfter` (the leaf's `notAfter` as a UTC timestamp such as `2027-12-05T10:24:02Z`; the colon-separated hex that `openssl x509 -fingerprint -sha256` prints after `Fingerprint=` is accepted), so the [expiry monitor](README.md#alarms-and-expiry-monitor) watches it: synthesis fails, naming the pin, while a pin in `sdiTestPeerSha256` has no date. Keep the test CA bundle narrow; update its pinned version only if the reviewed CA changes. Remove the retired pin after the transition, and its `sdiTestPeerNotAfter` entry in the same change (a date for a pin that is no longer configured also fails synthesis).

   *In italiano:* nella stessa modifica del profilo che aggiunge il nuovo pin a `sdiTestPeerSha256`, aggiungi `<sha256>=<notAfter>` a `sdiTestPeerNotAfter`; quando togli il pin dismesso, togli anche la sua data. La sintesi fallisce, nominando il pin, se un pin non ha la data o se una data nomina un pin non configurato.
6. Repeat the `npm run deploy:prod` plan, the owner-approved deploy of the frozen assembly and the negative/positive TLS checks for every certificate, trust-store or peer-pin change. Imported ACM certificates and the existing CA bucket remain operator-managed. Termination/deletion protection and retained inbox/key/logs require a deliberate cleanup plan to stop recurring receiver costs without losing test evidence.

### The peer pin list

`sdiTestPeerSha256` in the profile becomes the receiver's `SDI_TEST_PEER_SHA256`. It is a comma-separated list of **one to four** entries. Each entry is `<fingerprint>` or `<fingerprint>@<notAfter>`:

- `<fingerprint>` is the SHA-256 of the SdI TEST client leaf certificate (DER): 64 hex digits, in any case, with or without `:` separators;
- `<notAfter>` is optional and has the form `YYYY-MM-DDTHH:MM:SSZ` (UTC, whole seconds). After that instant, the entry no longer authorizes its certificate. Use the certificate's own expiry, or an earlier instant to retire a pin early.

The receiver matches every fingerprint exactly and always checks the certificate's own validity dates as well: a `notAfter` never extends a certificate. Synthesis refuses an empty entry, a fifth entry, a repeated fingerprint or any other format, and so does the receiver at boot. A receiver that refuses its list exits before it listens, so the ECS deployment circuit breaker rolls back to the previous task-definition revision. Canonical form keeps a single bare pin unchanged, so an unchanged list never creates a new task-definition revision. Changing the list always does.

The current list is the single pin `61d7b06c3abbac6ebe6163461705208ea1478581cb66e09a11a1a6c4220a0bbb`. Update this sentence in the same commit as the profile; the infrastructure tests check that the profile value appears in this runbook.

### Rotating the SdI TEST peer pin

The goal is to make the rotation a configuration change, with both the outgoing and the incoming SdI TEST leaf accepted during an overlap.

1. **Get the replacement from the official source only.** That source is the test kit in the channel's [Sistema di Accreditamento](https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf), downloaded by the channel's accredited operator. Community reports describe it as the "KitDiTest", available before *Gestione test di interoperabilità*, with the SdI TEST client as `SistemaInterscambioFatturaPATest.cer`. Check the actual file name in the kit you receive. **Never** use the public `https://www.fatturapa.gov.it/export/documenti/ws/sdi_client_test.cer_` or `sdi_client_prod.cer_` files. They expired on 6 December 2020 (SHA-256 `07:68:DC:DF…`) and on 3 November 2018. Do not take a fingerprint from e-mail, a forum or another channel's configuration.
2. **Verify it offline** with `npm run sdi:certificates` ([options](../docs/sdi-integration-testing.md)), passing the new leaf as `--test-peer` (and `--test-peer-sha256` to compare it with an expected fingerprint). Every check must pass, in particular `testPeer.chain` against the reviewed TEST CA, `testPeer.commonName`, `testPeer.extendedKeyUsage` and `testPeer.validity`. Record `certificates.testPeer.sha256Fingerprint` and `certificates.testPeer.validUntil` from the report. The report prints `validUntil` with milliseconds (`.000Z`); drop them to write a `notAfter`.
3. **Write the overlap list** in [`infra/deploy/prod.context.json`](deploy/prod.context.json): the old pin bounded by its expiry, then the new pin. Give the new entry its own certificate expiry too, so the planned pin-expiry check (roadmap PR-04) can read it:

   ```json
   "sdiTestPeerSha256": "61d7b06c3abbac6ebe6163461705208ea1478581cb66e09a11a1a6c4220a0bbb@2026-12-05T10:24:02Z,<new fingerprint>@<new notAfter>"
   ```

   Update [the current list](#the-peer-pin-list) in this runbook in the same commit, and open the change as a reviewed PR.
4. **If the new leaf chains to a different CA** (step 2's `testPeer.chain` fails against the current `CAEntratetest.pem` but passes against a CA from the same kit), the trust store must change too, because the ALB verifies the chain before the receiver checks the pin. Upload a new bundle that contains **both** TEST CAs for the overlap (PEM certificates only, no keys or leaves) as a **new object version of the same key**. Record its `VersionId` and SHA-256, then set `sdiTruststoreVersion` and the deployment record above to that version. **Never delete the previously pinned object version.** The deployed trust store and any rollback depend on it. In the saved diff, the `PeerTruststore` must be modified in place, never replaced. If the new leaf chains to the same CA, the ALB, its listener and the trust store stay unchanged.
5. **Plan and get owner approval:** run `npm run deploy:prod -- plan --stacks SdiTest`. The expected diff is a replacement of the receiver's `AWS::ECS::TaskDefinition` (a new revision) and an update of the `AWS::ECS::Service` that uses it. The task definition changes `SDI_TEST_PEER_SHA256` and, because the image is built from the repository root, possibly the container image tag ([infra/README.md](README.md#production-deploy-profile-and-preflight)). There is no change to the inbox, its key, the logs bucket, the ALB, the listener or DNS, and the trust store changes only in the case of step 4. The owner deploys the frozen assembly with `npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>`. ECS starts the new task before it stops the old one (minimum 100%, maximum 200%), and the circuit breaker rolls back a task that fails to start or to become healthy.
6. **Verify:** the service is stable at its desired count on the new revision, `aws ecs describe-task-definition` shows the new list in `SDI_TEST_PEER_SHA256`, the target is healthy, and the negative TLS checks of item 2 in the verification list above still pass. A positive check needs a real SdI TEST call through the portal's interoperability process. Never use a self-made probe.
7. **Retire the old pin** after its `notAfter`, in a later reviewed PR and owner-approved deploy, and remove the extra CA from the trust bundle the same way if step 4 applied. This is cleanup: the old entry's `notAfter` has already stopped authorizing it.

**If no replacement arrives before 5 December 2026 at 10:24:02 UTC**, accept the TEST downtime. From that instant, the listener rejects the expired client certificate during the TLS handshake and the receiver would also reject it. Interoperability testing stops, and no data is lost. Do not enable `ignoreClientCertificateExpiry`, pin a different certificate or broaden the trust bundle to bridge the gap. You can scale the receiver to zero (see below) until the kit arrives.

### Receiver desired count

The `sdiReceiverDesiredCount` profile key sets the ECS service's desired count. It is a string from `"0"` to `"2"` (at most one task per Availability Zone). The profile sets `"1"`, which is the deployed state today; when the key is absent, the count is also 1. After the rotation, or after the expiry if no replacement arrives, set it to `"0"` outside interoperability test windows, and back to `"1"` before a window (decision D-09). Each change is a reviewed PR to the profile and an owner-approved SdiTest deploy. A count change alone updates only the service: it creates no new task-definition revision.

At zero, the ALB, its listener, the trust store, DNS, the inbox and the retained resources stay in place, and the two TEST paths receive HTTP 503 from the ALB because no target is registered. Zero saves the Fargate task and its public IPv4 address, roughly USD 14/month at the prices below. The ALB and its trust store keep costing about USD 24/month, plus their own addresses. **Never change the count by hand** (for example `aws ecs update-service --desired-count`). That drifts from CloudFormation, bypasses the owner gate, and the next deploy resets it.

## Cost estimate and sources

Reviewed on 12 November 2026. At 730 hours/month in Milan, ALB ($0.0265/hour), its associated mTLS trust store ($0.0059/hour), 0.25 vCPU ($0.0486/vCPU-hour), 0.5 GiB memory ($0.0053/GiB-hour) and approximately three public IPv4 addresses ($0.005/address-hour) total about **USD 45.41/month before LCU, KMS, storage, logs, request and transfer charges**. Allow roughly **USD 40–60/month for low-volume testing**; this is an estimate, not a cap. Extra tasks during rollout, ALB scaling, large traffic or longer retention add cost. There is no NAT gateway and no paid Inspector/Shield Advanced feature enabled by this stack.

Primary AWS references: [ALB mTLS and certificate headers](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/mutual-authentication.html), [versioned trust-store configuration and optional CRLs](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/configuring-mtls-with-elb.html), [Lambda synchronous payload limits](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html), [Fargate task sizes and networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-tasks-services.html), [S3 conditional PUT and KMS permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html), [CDK bootstrap image repository](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html), [Milan ECS price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/eu-south-1/index.json), [Milan ELB price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSELB/current/eu-south-1/index.json), [public IPv4 pricing](https://aws.amazon.com/vpc/pricing/).

## Riepilogo in italiano

**Rotazione del pin SdI TEST.** Il certificato client SdI TEST oggi autorizzato (SHA-256 `61d7b06c3abbac6ebe6163461705208ea1478581cb66e09a11a1a6c4220a0bbb`) scade il **5 dicembre 2026 alle 10:24:02 UTC**. La chiave `sdiTestPeerSha256` del profilo [`infra/deploy/prod.context.json`](deploy/prod.context.json), che diventa `SDI_TEST_PEER_SHA256` nel ricevitore, accetta da una a quattro impronte separate da virgola. Ogni voce è `<impronta>` oppure `<impronta>@AAAA-MM-GGThh:mm:ssZ`: dopo quell'istante (UTC) la voce non autorizza più il certificato. Il ricevitore confronta ogni impronta in modo esatto e controlla sempre anche le date di validità del certificato. Una lista malformata blocca il synth; se arrivasse comunque al ricevitore, questo non si avvierebbe e il circuit breaker di ECS tornerebbe alla revisione precedente. Una lista invariata non crea una nuova revisione della task definition.

1. Prendi il nuovo certificato **solo** dal kit di test del [Sistema di Accreditamento](https://www.fatturapa.gov.it/export/documenti/guide/Guida-SA_v2.0.pdf) del canale. **Mai** dai file pubblici `sdi_client_test.cer_` e `sdi_client_prod.cer_` di fatturapa.gov.it, scaduti nel 2020 e nel 2018.
2. Verificalo offline con `npm run sdi:certificates` (catena verso la CA TEST, nome, uso TLS client, validità) e annota impronta e scadenza (`validUntil` senza i millisecondi).
3. Scrivi la lista di sovrapposizione nel profilo, cioè il vecchio pin con la sua scadenza seguito dal nuovo pin, e aggiorna questo runbook nello stesso commit.
4. Se il nuovo certificato dipende da un'altra CA, carica un bundle con entrambe le CA TEST come nuova versione dello stesso oggetto S3 e aggiorna `sdiTruststoreVersion`. **Non cancellare mai** la versione fissata in precedenza.
5. Esegui `npm run deploy:prod -- plan --stacks SdiTest`. Il diff atteso è una nuova revisione della task definition e, se serve, l'aggiornamento del trust store. Il deploy richiede l'approvazione del titolare (`--owner-approved`).
6. Dopo la scadenza, rimuovi il vecchio pin con un altro deploy approvato.

Se il kit non arriva in tempo, accetta il fermo dei test: non si perdono dati. Non disattivare il controllo di scadenza e non allargare il trust store.

**Numero di task del ricevitore.** `sdiReceiverDesiredCount` (stringa da `"0"` a `"2"`; il profilo indica `"1"`, che è anche il valore predefinito) imposta il numero di task ECS. Dopo la rotazione, impostalo a `"0"` fuori dalle finestre di test di interoperabilità e riportalo a `"1"` prima di una finestra. Ogni modifica passa da una PR sul profilo e da un deploy SdiTest approvato dal titolare, **mai** a mano con `aws ecs update-service`. Con zero task l'ALB resta attivo e risponde 503 sui percorsi di test. Si risparmiano circa 14 USD al mese, mentre l'ALB continua a costarne circa 24.
