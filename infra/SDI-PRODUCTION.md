# Production SdICoop operations

Use this runbook for the hosted direct B2B channel. The [English](../apps/docs/src/content/docs/en/api/sdicoop.md) and [Italian](../apps/docs/src/content/docs/it/api/sdicoop.md) guides cover API clients. The [TEST runbook](SDI-TEST-GATEWAY.md) covers interoperability exercises. The local simulator, TEST accreditation, a production service agreement, a healthy AWS endpoint, an assigned B2B code and a company's mandate are separate pieces of evidence.

## What this deployment changes

| Boundary | Production behavior |
| --- | --- |
| `Openfatture-prod-SdiTest` | Keeps the shared FQDN and HTTPS listener. Adds two production Fargate tasks with a separate security group, role, log group, KMS key, versioned inbox, receipt queue and dead-letter queue. The historical stack name stays fixed. |
| `Openfatture-prod-App` | Hosts the API, key-only job dispatcher, sender, receipt consumer, JDK XMLDSig verifier and alarms. Only the sender role may read the production mTLS client secret. |
| Data and Identity | Reuses the ledger, workspace, fiscal archive and identity resources. No new identity pool or table. |
| Tenant | Starts inactive. The operator ID and transmitter VAT do not identify a customer account. Each company needs a separately reviewed binding. |

The service agreement names `https://sdi.openfatture.com/prod/RicezioneFatture` and `https://sdi.openfatture.com/prod/TrasmissioneFatture`. Only POST reaches either production target. ALB verifies the client chain and expiry. Each receiver independently checks its exact leaf fingerprint and certificate dates. The TEST service has no production queue or ledger permission. The outbound client uses only `https://servizi.fatturapa.it/ricevi_file`, TLS 1.2, server-name validation, a trusted chain and the reviewed issuer fingerprint.

The initial scope is ordinary private FPR12 XML and the B2B outcomes RC, MC and NS. Production PA signing, PA outcome management, ZIP, P7M and simplified invoices are outside this workflow. A signed SdI receipt is distinct from an invoice signed by a supplier. The verifier checks the receipt's direct signature, whole-document reference, digests, permitted transforms, signer identity, signing usage, issuance by the pinned production authority and validity at arrival. It does not perform online revocation checks or validate a supplier's signature. Review revocation arrangements and any new signing chain with the channel operator.

## January 2027 schema change

The [20 November notice](https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/) sets the effective date to 11 January 2027. The sender applies the Europe/Rome handoff day. The receiver uses the originally recorded gateway arrival, including on redrive. On that date the ordinary XSD changes from 1.2.3 to 1.2.4 and the [SdI specifications move to 1.8.5](https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf). The issuer profile, routing configuration and `FPR12` wire identifier stay unchanged. The sender still caps each file at 5,000,000 bytes. The receiver accepts up to 5 MiB. A date outside the reviewed calendar puts the file on hold. For standalone checks and an RF19 example, see the [API guide](../apps/docs/src/content/docs/en/api/sdicoop.md).

## Before deployment

1. Check the responsible legal entity and the endpoints against the private agreement. Keep that agreement, CSRs, credentials, mandate documents and portal captures outside version control.
2. Use a clean checkout based on `origin/main`, Node 22, a JDK with `javac`, `java` and `keytool` (17 or 21), AWS CLI v2 and Docker. Use a protected release directory and the production profile's AWS account in `eu-south-1`. Run `npm ci --ignore-scripts` and `npm run deps:install-scripts -- --rebuild`.
3. Inspect the pins in [the deploy profile](deploy/prod.context.json). Match each leaf with `openssl x509 -in CERT -noout -dates -subject -issuer -fingerprint -sha256` and verify its issuing CA. Do not copy any key into the profile, shell variables, Lambda environment, Docker context or command arguments. Supply only file paths. The local certificate and key must be separate, operator-owned private files.
4. Run `npm run sdi:production -- status`. It checks the account and deployed stack outputs. It reads secret policy and version metadata only when a sender exists. A false value for `recipientConfiguredInProfile` means routing is withheld. A true value alone says nothing about whether the portal has assigned that code.
5. Check the client locally without making an HTTP request.

```sh
umask 077
export AWS_REGION=eu-south-1
npm run sdi:production -- tls-local --certificate /secure/client.pem --private-key /secure/client.key
```

A successful TLS handshake proves connectivity from that host. It cannot establish an SdI application outcome.

## Deployment and verification

Follow the [production deployment procedure](README.md#production-deploy-profile-and-preflight). Keep `OPENFATTURE_ALARM_EMAIL` and `OPENFATTURE_SDI_READINESS_FILE` private and unchanged across plan and deploy. The latter holds public TEST metadata only. Never enable production in the TEST readiness JSON. The channel flag is `sdiProduction` in the reviewed profile.

```sh
npm run deploy:prod -- plan --stacks SdiTest,App --out /secure/release/assembly
```

Inspect the saved diff, owner findings, assembly digest and stack selection. The new ingress exports must be available before App. Confirm the shared listener keeps mTLS VERIFY and that the trust store changes in place. The existing TEST task gets a new revision. Confirm retention of existing data, the empty secret and the sender-only resource policy. Verify that no logs or outputs include unredacted secrets. Do not publish unreviewed deployment files. Review AWS charges for the two additional continuously running tasks, their addresses, KMS, storage, requests, alarms and logging.

After merge, rerun the plan at the exact `origin/main` commit. The owner executes the following at an interactive terminal and reviews the permission changes. Use the reviewed SHA-256 printed by that specific plan.

```sh
npm run deploy:prod -- deploy --owner-approved "$REVIEWED_SHA256" --out /secure/release/assembly
npm run sdi:production -- status
```

Bootstrap the client **only on first installation** after the stack has created the empty secret. The tool checks the deployed sender role, stage, pinned identity, expiry, matching key, resource policy and previous secret versions. It cannot overwrite an existing client. The private key is passed in memory to Secrets Manager. Never paste the key into a terminal command, GitHub or chat.

```sh
npm run sdi:production -- bootstrap --certificate /secure/client.pem --private-key /secure/client.key
npm run sdi:production -- verify
```

`verify` checks two healthy targets, the mTLS listener and routes, the active trust store, deployed pins and queue configuration, dead-letter depth and a negative unsigned receipt fixture. It invokes the consumer with no records and the sender with `{"type":"tls-check"}`. This sends no SOAP or invoice. An unconfigured code can coexist with a healthy transport. Verify the actual client version and certificate rotation date before enabling tenants. Keep the first real fiscal transmission separately authorized, with the intended supplier, recipient, amount and number confirmed.

## Recipient code

The [Agenzia delle Entrate technical specification](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=27) describes the separate code request available to a receiving channel in production. In the authenticated Sistema di Accreditamento, open **Richiesta codici destinatario B2B** for the approved production receiving channel. Match the operator identity, channel and active seven-character code. Save the portal confirmation privately and record the time and reviewer. A supplier's old invoice, a TEST code, an office code, a VAT number or a production agreement without an assignment cannot establish this mapping.

Only after verification, add `sdiRecipientCode` under `context` in the profile. Use the exact uppercase assignment. The deploy guard records this as an owner-reviewed change. Reject `0000000` and `XXXXXXX`. This configuration supports one channel code. Keep the current registered receiving address in place until the business authorizes a cutover. Check the [Revenue Agency guide](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html) before changing any registration.

## Personal RF19 verification before activation

The pilot procedure follows [the ownership checks](../docs/roadmap.md#48-sandbox-vs-live-vat-ownership-verification-and-live-activation-decisions-d-05-d-18) under §4.8. The service agreement identifies the channel. The specific business still needs evidence of control and a reviewed direct-channel mandate. Check which entity provides the service, which entity operates the channel and whether the applicable terms actually cover direct sending and receipt. Manual upload or Aruba terms alone do not describe that route.

1. The signed-in owner selects the relevant activity and opens **Verifica per l’invio reale** on the test banner. The browser reads the live company and fiscal profile only on that page. It never submits a request. **Scarica il riferimento** saves a local JSON file containing two workspace IDs and a profile version. Confirm the full IDs independently with the owner. This file is an unsigned locator, so anyone could have created it.
2. Transfer that reference privately into an operator-owned directory outside version control (directory mode 0700, file mode 0600). Keep the original and the checklist confidential. Never put these in a support ticket, commit, terminal history or log. From a clean checkout with the production AWS profile run the first command below. It checks the account, company, profile, version and eligibility, then creates a new, blank private file. Existing files are never replaced.
3. During the operator video check compare the holder and live profile with the original VAT registration certificate or relevant company extract and a photo ID. Do not retain images, scans, full document numbers, screenshots or video. In the checklist use an internal operator ID, the type of proof (`certificato_attribuzione` or `visura`), ID type (`carta_identita`, `passaporto` or `patente`) and only its last four characters. Check the owner's role, existing employee permissions and live keys. Review sending and receiving separately from permission to issue a specific invoice. Record actual acceptance of the applicable mandate, its version and an opaque record reference. Use ISO timestamps with a time zone. Leave incomplete checks false and stop if any detail is disputed.
4. After the human review run the second command. It validates the checklist structure, checks the live versions again and returns its SHA-256 digest. If anything changes, repeat the review. The output does not establish identity, validate a legal text or authorize activation. Keep the reviewed file in the protected evidence store. The existing binding process records a digest only.

```sh
npm run sdi:production -- prepare-personal --reference /secure/openfatture-reference.json --out /secure/checklist.json
# Pause here for the independent review.
npm run sdi:production -- check-personal --checklist /secure/checklist.json
```

Both operations only read AWS. Neither file is accepted by `binding`. The current direct adapter covers both sending and receiving. Stop if the mandate does not cover both. Before a separately authorized activation, use the reviewed versions and digest below. Keep the registered inbound destination unchanged unless the business requests a separate change.

## Company activation

Use the correct production `acct_…` and `cmp_…`. Confirm authority to issue and receive, the live fiscal profile, VAT ownership and legal mandate. A dashboard user typing a VAT number never claims another company's deliveries.

```sh
npm run sdi:production -- company --account "$ACCOUNT_ID" --company "$COMPANY_ID"
```

The read-only command reports current versions and eligibility without dumping the profile. Prepare a private, mode 0600 review file outside the repository. Replace the illustrative fields with reviewed values, including the SHA-256 digest of the evidence. Do not include the evidence itself.

```json
{
  "action": "activate",
  "account": "acct_…",
  "company": "cmp_…",
  "vat": "<11 digits>",
  "taxCode": "<reviewed codice fiscale>",
  "companyVersion": 1,
  "profileVersion": 1,
  "evidenceSha256": "<64 lowercase hexadecimal characters>"
}
```

```sh
npm run sdi:production -- binding --review /secure/sdicoop-review.json
npm run sdi:production -- company --account "$ACCOUNT_ID" --company "$COMPANY_ID"
```

The operator confirms the exact action and company at the terminal. The transaction verifies the versions, reserves one unique VAT claim and records the binding, audit digest and company change. A conflicting claim or an identity edit stops the operation. Use `suspend` to pause an existing mandate and `resume` after review, each with a fresh review file. Suspension preserves the VAT claim. It cannot recall an in-flight invoice. Delayed outbound receipts can still reconcile against their original filename.

## Recovery

- **Intake** stores raw bytes, hashed attachments and a versioned manifest before it queues the manifest key and acknowledges a delivery. An S3 or SQS failure returns a fault. A replay can enqueue the same key. The consumer rechecks the manifest, environment, operation, peer, content digests, XSD and receipt signature. Unsupported or untrusted deliveries never become a user's file.
- **Outgoing** jobs reserve a unique transmitter filename and finish their database job before one network call. `dispatch_started` with `reconciling` means SdI might have received the file. A timed-out process, failed response or operator alarm requires review. Never reset a job or reissue the file based on a timeout. Compare the archived bytes, SHA-256, filename and SdI ID against the authenticated portal. A valid receipt can resolve uncertainty even before the immediate SOAP response arrives.
- **Receipts** bind both directions of the filename and SdI ID relationship. A replay of the same outcome does not create another notification. Contradictions, including the same ID with different bytes, require investigation. Do not apply a manual status overwrite.
- **Incoming** files need both the configured channel code in the delivery metadata and the verified buyer VAT claim. With either missing they stay in the restricted inbox. Check for pending items as soon as the code or company is enabled. No account receives a file by channel code alone.
- **Alarms** cover ingress faults, target health, handler failures, stalled queue age, ambiguous sends, quarantine and dead letters. Inspect sanitized message IDs and event categories first. The receipt queue has a 360-second visibility timeout, five receives and a 14-day retention limit. Review incidents well before expiry. The versioned inbox persists independently of the queue.
- **Replay** only a reviewed receipt manifest after fixing the cause. Check the original immutable key against the exact `prod/<context>/<service>/<operation>/<sha256>/manifest.json` pattern. Redrive only the corrected deliveries to the production receipt queue, with bodies containing only `{"key":"…"}`. Confirm one ledger outcome and no new alarms before resolving the incident. Never point a redrive at the transmission outbox. Preserve all original bytes and historical pin evidence.
- **Evidence** uses governance retention in `FiscalArchive` for 11 years on issued files, delivery evidence and incoming originals with metadata, and two years for rejected files and NS. These are storage controls. Arrange statutory preservation separately. Restrict access to the private ingress archive and review retention and erasure according to the operator's policy.

## Rotation

Keep production and TEST pins separate. Trust bundle changes must preserve both verified CA chains during overlap. Build a PEM file containing only reviewed CA certificates, with no blank lines, private keys or end-entity certificates. Upload to a new content-addressed path in the private versioned bucket. Pin both the SHA-256 path and the exact version ID. Preserve earlier versions for rollback. Review the [ALB certificate bundle requirements](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/mutual-authentication.html).

Allow up to four dated production peer fingerprints in `sdiProdPeerSha256`. Keep a former pin available for historical manifest validation until the inbox is drained. Its deadline prevents new admissions after expiry. Only one sender identity is pinned by `sdiClientSha256`. Suspend outbound dispatch for rotation, review the new certificate and key locally, then coordinate a controlled Secrets Manager version transition with the matching owner-approved profile. The bootstrap command refuses rotation. Recheck the government server issuer, the receipt signing authority and its validity dates independently. Never weaken the host, leaf or signature check to recover availability.

If deployment fails, inspect CloudFormation rollback status, both ECS deployments, the listener and TEST traffic before proceeding. Keep the receiver and its evidence reachable. Never delete retained buckets, queues, keys or the credential to retry a deploy. For a live incident pause affected companies, retain the shared trust version and use a reviewed forward fix. The protected-resource preflight will refuse a rollback that would remove state.
