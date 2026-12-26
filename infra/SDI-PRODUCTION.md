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

The [ownership check](../docs/roadmap.md#48-sandbox-vs-live-vat-ownership-verification-and-live-activation-decisions-d-05-d-18) and the direct-channel mandate are separate decisions. The service agreement identifies the channel. It does not confirm the business that owns a particular VAT number. An approved personal request leaves `live_status=inactive`, with no sender, recipient route, invoice or numbering change.

### Enabling document collection

The inbox is **off by default**. When it is off, the owner can still download a private `personal_review_reference.v1` from **Verifica per l’invio reale** on the test banner. Its account, company and version locate the record. The reference is unsigned and anyone could create it. Never request scans or a one-time code by chat, ticket or email.

1. Complete [the publication checklist](../legal/vat-review/README.md). Production synthesis checks both languages, the controller, the privacy contact, the reviewed version and its digest, independently of the sign-up gate. Leave the existing notice unchanged during development.
2. Arrange an individually attributable reviewer session using MFA, temporary AWS credentials, an encrypted workstation, a protected terminal and a disposable offline viewer. Require a dedicated role. This change grants no new human principal access. Authorize the operator to read the protected stack outputs, read the required company, owner, profile and review records, query only the verification partition of GSI2 and transact decisions, audit records, outbox events and conditional VAT claims in the Ledger. Constrain document reads and deletes to `proof/*` in the exact inbox. Keep download access away from the tenant API, support staff, keys, web clients and other workloads.
3. After approval, set the boolean `context.reviewUploads` to `true` in the production deploy profile and plan the App change. Review the gated change and release digest. Keep the existing `sdiProduction` and identity settings. Use a clean checkout matching the release for the commands below. Test a synthetic case in isolation before enabling real intake.
4. Check the stack output `VatReviewInboxName`, the HTTPS-only POST origin in the browser CSP and runtime configuration, no public or ACL access, the one-day expiry rule, disabled versioning and no replication or backups of documents. The API can sign fixed POST fields, check a single opaque prefix with at most four results and request deletion. It cannot download an object. The administrator reviews actual file integrity separately.
5. Check access monitoring before accepting a case. Use CloudTrail S3 data events for review reads and deletes, and monitor errors, unexpected principals, ageing requests and the expiry backlog. Keep these records restricted and redact application logs. If using S3 access logs, choose a separate encrypted destination and limit the logging service to this source account and bucket. Never log forms, temporary credentials, headers, request bodies, hashes or document bytes. Budget for [S3 storage and requests](https://aws.amazon.com/s3/pricing/), any transfer, audit events and log retention. One attempt holds at most 15 MiB in S3 Standard, with up to six starts per company per UTC day.

### Processing a request

Only the signed-in, confirmed owner of an eligible live RF19 business can start one. The browser asks for both ID sides plus either the certificate or a manually entered VAT number matching the current profile. A manual number requires independent ownership evidence. No call with the holder is part of this flow.

Use a new private directory outside a repository on each pass. The list operation reads the key-only index, then reads the actual records and current membership. Only eligible submissions produce private case references. A newly submitted case may take a moment to appear.

```sh
umask 077
mkdir -m 700 /secure/review-batch
npm run sdi:production -- list-reviews --out /secure/review-batch
npm run sdi:production -- review-vat --reference /secure/review-batch/vfy_CASE.json --out /secure/review-batch/proposal.json
```

Replace the example filename with the generated case file. Give each decision a fresh output path. Never put personal or fiscal details in paths, arguments or references.

1. Type `inspect` on a private terminal. Only after the current case is confirmed does the tool fetch the exact expected keys. It checks bucket ownership, type, length, encryption, SHA-256 and file signatures before placing copies and minimal live profile details in a mode-0700 directory on Linux tmpfs. The window ends at the earlier of the request expiry and 15 minutes. A signature check cannot detect malicious document content. Use a patched, isolated viewer with networking, scripting, clipboard sharing, caching and thumbnails disabled. Never run document content, follow links, print or retain a copy.
2. Check both ID sides against the live holder and tax code. Check the allocation certificate against the holder, tax code and VAT number. For a manually entered number, compare the status and holder using the [Agenzia delle Entrate VAT verification service](https://telemanagrafici.agenziaentrate.gov.it/VerificaPIVA/Scegli.jsp) or another approved authoritative record. Complete the agency’s security challenge personally. A [VIES result](https://europa.eu/youreurope/business/finance-and-tax/vat/check-vat-number-vies/index_en.htm) alone concerns cross-border registration. It cannot settle an Italian ownership check. Supply an opaque internal record reference starting with `ref_` followed by 8–64 letters, digits, underscores or hyphens. Only its digest goes into the proposal. Typing the VAT number cannot establish ownership.
3. Use `reject` for unusable or mismatched evidence. If integrity checks fail, no approval is possible. Investigate first and restart with `reject` to decline an unusable submission without opening it. Press Enter to cancel an undecided review. Close the viewer before confirming. The tool removes the temporary copies on normal return, error or cancellation. After a crash check the isolated workstation for residual previews and destroy the disposable environment.
4. Type the displayed verdict and case suffix. A private mode-0600 proposal records the case, method, notice version, decision, time and reviewer digest. The ledger audit records the proposal digest. **A proposal alone does not prove a commit.** Confirm the command result and current company status. A changed membership, company, profile, withdrawal, conflicting claim or competing decision blocks a stale approval. On an uncertain result read current status and reconcile the audit before any retry.
5. Approval reserves one VAT number for this company. Rejection lets the owner try again. On a committed decision the tool requests object deletion. If `erased` is false investigate the deletion failure and confirm eventual cleanup. Do not repeat a committed decision. Protect the audit proposal under the reviewed retention policy and dispose of queue files after reconciliation.

### Withdrawal, expiry and recovery

The owner can withdraw pending or interrupted transfers from the same screen. A ten-minute form is bound to the exact key, checksum and bytes. A replay during that window can replace only those same bytes. Withdrawal prevents review immediately. Storage cleanup includes the [asynchronous S3 lifecycle](https://docs.aws.amazon.com/AmazonS3/latest/userguide/troubleshoot-lifecycle.html) for abandoned uploads, replay and deletion failures. Physical removal may occur later than the review deadline.

Run the following command at each queue check and before closing intake. Type `expire` to clear only overdue entries. It removes their working metadata and index pointers, resets pending status and requests deletion. The API, reviewer and decision path enforce expiry even if this pass has not run. Monitor `deferred` and check for stranded entries. A new review can replace a stale request.

```sh
npm run sdi:production -- expire-reviews
```

For a planned shutdown, drain, withdraw or expire open submissions first. Disable the gated feature, revoke reviewer access and account for the retained bucket and its lifecycle. In an incident, stop admission and restrict object access immediately, then reconcile any pending requests and cleanup. Removing the stack does not destroy this retained bucket.

### Earlier private references

`prepare-personal` and `check-personal` remain read-only compatibility commands for the earlier, separately documented hands-on review. The previous checklist cannot approve an upload or replace the channel mandate. The original binding flow cannot bypass an existing document-review record. Use a fresh review after a rejected, withdrawn or expired case.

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

Read the production receiver log for `sdi.prod_fault`. Compare the timestamp with the load balancer request. An accepted one-way HTTP request can still need review. The [intake layout](../apps/sdi-gateway/README.md#production-intake-and-held-notices) separates raw bytes and review records from the fiscal queue.

| Signal | Operator action |
| --- | --- |
| `disposition=held` and HTTP 202 | Open the review immediately. SdI may stop retrying. The authenticated notification is in encrypted storage. The invoice still awaits a verified outcome. |
| `disposition=held_retry` | The incoming request was saved and the sender received an error. Check for a later successful delivery before taking any recovery action. |
| `receipt_storage` or incomplete request | Check the receiver, S3, KMS and SQS. A committed arrival may exist. A failed write or enqueue gets a fault so the sender can retry. |
| Earlier `soap_header` fault without a capture | The older receiver could reject the request before storing it. An ingress time alone identifies neither the invoice nor the outcome. Check the authenticated portal by SdI ID and original filename. |

Use the production profile in a restricted operator session. Choose the UTC date of the fault. The command needs read-only access to the relevant inbox prefix and its KMS key. No new access grants are bundled with the receiver.

```sh
npm run sdi:production -- held --day 2026-12-21
```

The command verifies the bucket owner, object checksums, linked digests, channel, arrival time and historical peer pin. It tries the current transport decoder in memory and prints only the service, time, size and fixed categories. `decodable` means that the transport parser now accepts the saved bytes. The command never writes, queues, sends or applies an outcome. Its count includes historical holds even after a later delivery succeeds.

Preserve each original. Review unfamiliar metadata in a restricted, offline viewer with external resource loading disabled. Add a synthetic regression case before updating the parser. For recovery use the exact captured bytes, channel, peer and original timestamp. Only a reviewed recovery through normal validation and deduplication can apply an outcome. Never send a held key to the receipt queue, edit the original, copy raw data to logs or tickets, invent a receipt or resubmit the invoice.

### Reconcile supplier invoices for one UTC day

The duty operator owns any `SdiQuarantine` alarm and incoming delivery report through resolution. Use a reviewed checkout in the restricted production session. Compare the output to the incident record and assign each unresolved arrival to an operator with a review time. Include the adjacent UTC day when converting an Italian date. Preserve the old receiving channel during handover. This inventory covers the encrypted gateway captures only. Reconcile portal deliveries and any earlier periods separately.

```sh
npm run sdi:production -- incoming --day 2026-12-21
```

The inventory is read-only. It checks every page of the incoming arrival prefix against the encrypted capture and canonical manifest, then looks up the buyer through the current VAT claim and compares the filed document. It prints a UTC timestamp, arrival digest and status per capture. The counts cover arrivals, including retries. `deadLetters` covers the shared queue, including transmission notifications. Treat even this reduced output as private. Run again after activity settles. A failed or partial command is never evidence of an empty inbox.

| State | Operator action |
| --- | --- |
| `recorded` | The incoming pointer and company file match the source, SdI ID and metadata digest. No replay. |
| `pending` | Allow the consumer and gateway retries to complete. Check processing logs, outage timing, the dead-letter queue and any previous recovery. Proceed only for an unresolved case. |
| `unclaimed_buyer`, `inactive_buyer` | Establish the buyer and authority independently. Verify the mandate covered the original arrival. Never bind a different company to force a match. Keep the case restricted and review again after legitimate activation or resumption. |
| `unroutable_buyer`, `channel_mismatch` | Check the official routing evidence and production configuration. The recipient code alone can never select a customer. |
| `decode_failed`, `unsupported_container` | Keep the capture in place. Check `held` and gateway errors. Use the approved alternative for access, including the previous provider when available. Resolve the format through a reviewed change and synthetic test. Never strip a signature, unpack an archive into a customer partition or override the buyer. |
| `invalid_capture`, `missing_manifest`, `invalid_manifest`, `conflict` | Escalate as a potential integrity or transport problem. Check whether a later retry is already recorded. Preserve the object versions, metadata and audit trail. The recovery command cannot create or repair objects. |

#### Assign and follow up on an exception

At each shift handover, check each UTC day since the previous inventory, including the last day reviewed and the current day. Repeat after an alarm. The daily comparison is the only one that discovers new arrivals. The backlog spans all days with assigned work. A zero backlog by itself does not establish that the inbox is clear.

```sh
npm run sdi:production -- incoming-cases --day 2026-12-21
npm run sdi:production -- incoming-backlog
npm run sdi:production -- incoming-history --day 2026-12-21 --arrival "$ARRIVAL_DIGEST"
```

Work through `unassigned`, `overdue`, `changed` and `missing`. Treat a missing capture as an incident even after a case closed. A late successful retry can change the observed status while an operator is working. Compare the original with the ledger again. Group repeat captures in the private incident, keep the individual arrival digests and reconcile each one. The daily `unresolved` count always counts files without a matching ledger receipt, including files the buyer obtained independently.

Use a named production session. Assign the case to yourself with the next check time agreed with the on-call lead. Save the private review outside the checkout, owned by you and mode 0600. Set `version` to zero for a new case and to the current follow-up version for any change. Use the exact `observed` value from the latest inventory, a UTC follow-up time with milliseconds and a digest of the evidence for this step in the restricted incident file. The dates and values below are illustrative.

```json
{
  "day": "2026-12-21",
  "arrivalSha256": "<64 lowercase hex characters>",
  "version": 0,
  "observed": "unsupported_container",
  "action": "claim",
  "followUpAt": "2026-12-21T15:30:00.000Z",
  "evidenceSha256": "<64 lowercase hex characters>"
}
```

```sh
npm run sdi:production -- preview-case --review /secure/case.json
npm run sdi:production -- update-case --review /secure/case.json --confirm "$CASE_PREVIEW_DIGEST"
```

Review the operator digest, arrival, source state, evidence, next version and deadline before confirming. The digest binds the reviewed observation and the AWS operator session. The incident record maps that digest to the person on duty. Use `claim` again at handover or on a new session. Check history on a conflict. An exact retry after a lost response reports the original committed version and the current version. Never reuse that result as evidence of the current file status.

| Action | Required evidence and result |
| --- | --- |
| `claim` | Open or take over an unresolved case. Set a future `followUpAt`. |
| `escalate` | Record an escalation to the responsible lead in the incident and set the next check time. The assigned operator stays responsible. No message is sent. |
| `confirm_recorded` | The assigned operator verifies a matching `recorded` arrival. Omit `followUpAt`. |
| `confirm_external` | For `unsupported_container` or `decode_failed` only, obtain independent proof of the buyer's access through an approved alternative. Set `independentAccessConfirmed` to true and omit `followUpAt`. This closes the manual task only. The original delivery remains unresolved in the inventory. |
| `reopen` | Reopen a closed case on new evidence. Set a future `followUpAt`. |

Only `update-case` writes this register. It atomically updates the current case, appends the previous record's digest and the reviewed change to history, and updates the open list. The separate `SDICASE` partition holds timestamps, fixed states and digests only. There are no taxpayer identifiers, messages or document bytes. Keep output restricted. The register neither posts a purchase nor changes the file, the queue, the routing claim or the mandate. Keep the existing alarms and original evidence until follow-up is complete.

#### Recover a pending delivery

Only for a confirmed `pending` case, privately reconcile the arrival, account, company, original SdI identifier and mandate at the time of receipt. Save a private JSON file outside the repository, owned by the operator and mode 0600. Use the evidence digest from the retained independent case record. The example contains placeholders.

```json
{
  "day": "2026-12-21",
  "arrivalSha256": "<64 lowercase hex characters from the inventory>",
  "account": "acct_…",
  "company": "cmp_…",
  "sdiId": "<original identifier>",
  "authorityAtReceipt": true,
  "evidenceSha256": "<64 lowercase hex characters for the case evidence>"
}
```

```sh
npm run sdi:production -- preview-incoming --review /secure/incoming.json
```

The preview matches the buyer and source, validates the configured channel and returns a digest for these exact inputs, current company and profile versions, target and dead-letter count. Save the observation and approval in the restricted incident record. A changed review or destination needs a new preview. Only after approval run the following command using the returned digest.

```sh
npm run sdi:production -- recover-incoming --review /secure/incoming.json --confirm "$PREVIEW_DIGEST"
```

Only the existing immutable manifest key goes to the normal inbound queue. This operation never calls the sender, changes a VAT claim, edits the ledger, writes a file or drains dead letters. `queued` means the queue accepted the message. For an uncertain reply, check the worker and inventory before another action. Recheck for `recorded`, verify the corresponding file in the correct workspace and record resolution. The operator must handle any original dead letter separately under the incident procedure. Never replay the whole queue to recover one delivery. The separate signed notification recovery still requires zero dead letters.

### Recover one signed notification

Use this procedure for a `decodable` hold on `TrasmissioneFatture` when the original live submission still shows `submitted`. It supports delivery (RC), non-delivery (MC) and rejection (NS). An incoming invoice, a missing submission ID, a PA notification, a signature failure or an inconsistent association needs separate investigation.

1. Work from a reviewed checkout in the production operator session. Use the UTC timestamp printed by `held`, including milliseconds. This is the time the gateway saved the request. The signed XML carries the fiscal event time, which can be earlier.
2. Cross-check the original transmission and expected outcome in the restricted records. Create a private JSON file outside the repository, owned by the operator with mode `0600` or `0400`. Use the live account and company IDs, the decimal SdI ID as a string, and the lowercase SHA-256 of the **original invoice XML**. The following example is synthetic.

```json
{
  "account": "acct_AAAAAAAAAAAAAAAAAAAAAAAAAA",
  "company": "cmp_BBBBBBBBBBBBBBBBBBBBBBBBBB",
  "receivedAt": "2027-01-02T03:04:05.678Z",
  "sdiId": "123456789012",
  "invoiceSha256": "1111111111111111111111111111111111111111111111111111111111111111",
  "outcome": "RC"
}
```

3. Preview the recovery. This reads the deployed configuration, protected inbox, claim pointers and live attempt. It runs the current parser and consumer checks in memory and invokes the production signature verifier. It never writes to the inbox, queue or ledger. The review file cannot supply XML, a peer, an object key, a destination or a replacement timestamp for the manifest.

```sh
npm run sdi:production -- preview-receipt --review /secure/receipt.json
```

4. If the result is `already_applied`, stop. For `ready`, review the single outcome and use its full preview digest only after approval. The command repeats validation and checks that the capture, signed receipt, destination and attempt version still match.

```sh
npm run sdi:production -- recover-receipt --review /secure/receipt.json --confirm "$PREVIEW_DIGEST"
```

5. A `queued` result means the normal receipt worker has work to do. Verify the signed notification, outcome and original attempt in the workspace. Check the worker and dead-letter queue. Repeat the preview to confirm `already_applied`. Keep the raw request, arrival record and hold intact. If a handoff times out, check the worker and attempt before retrying. The command verifies each immutable write by reading the bytes back and queues only the normal v2 manifest key. A conflicting first writer stops recovery. The worker deduplicates delivery and archives the signed file.

Preview requires the existing channel health reads, inbox list/read and KMS decryption, ledger reads and invocation of the signature verifier. Recovery also needs conditional object creation under the decoded notification prefix, use of the inbox KMS key for encryption and permission to send to the receipt queue. This procedure grants no permissions and requires neither the client key nor access to the SdI sender.

### Reconciliation and incident checks

- **Intake** writes verified deliveries as hashed attachments and a v2 manifest, then enqueues only the manifest key. A replay can enqueue the same key. The consumer checks the manifest, environment, operation, peer, content digests, XSD and receipt signature before reconciliation.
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
