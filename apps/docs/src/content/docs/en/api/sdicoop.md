---
title: Live invoices and receipts via SdICoop
description: Check the activation boundary, reconcile a send, retrieve signed evidence and read incoming XML by company.
sidebar:
  order: 6
fiscal: true
last_reviewed: 2026-12-23
sources:
  - https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf
  - https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
  - https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_
---

:::caution[Live mode can transmit a real invoice]
For exercises use the [sandbox](/docs/en/api/sandbox/) and test keys. This guide describes the hosted API when the direct channel is deployed and the operator has activated your company. Creating a company, choosing live mode or adding a key cannot activate it. The example below only reads data.
:::

## Verify a personal VAT number

Select your flat-rate (RF19) business and choose **Check live sending** on the test banner. Check the live profile first. Where uploads are off you can save a private reference. This file locates your profile. It does not submit a request or prove ownership.

1. Upload the front and back of your photo ID as separate JPEG, PNG or PDF files up to 5 MB each.
2. Attach the VAT registration certificate or choose **Enter number** and type the 11 digits. They must match the profile. A reviewer will check ownership independently. Get the certificate from the [Italian Revenue Agency’s private area](https://agenziaentrate.gov.it/portale/web/guest/area-riservata) using its [certificate guide](https://www1.agenziaentrate.gov.it/web_app_entrate/fisco_a_portata_di_click.html).
3. Read the notice, confirm ownership and choose **Submit for review**. You can withdraw a pending request. If an upload stops, choose **Check again** before starting over.

Approval confirms ownership. Sending and receiving also require a direct-channel mandate and activation. Keep document pictures and codes out of email and chat.

### Status and private API

Only the owner’s session can use these endpoints with a selected company and live mode. API keys have no access. [Check status](/docs/en/api/operations/get-vat-review/), [prepare the forms](/docs/en/api/operations/prepare-vat-review-uploads/) and [submit or withdraw](/docs/en/api/operations/update-vat-review/). When `enabled` is false uploads are disabled. The forms last ten minutes. The reviewer has 24 hours from the start of the upload process. After a `409 review_changed` response, read the profile and status again. Keep forms and document data out of logs.

| Action | Request | Result |
| --- | --- | --- |
| Read | `GET /v1/company/vat_review` | `enabled`, current profile version, status and expiry |
| Prepare | `POST /v1/company/vat_review/uploads` | Single-purpose forms for `front`, `back` and, with `proof=certificate`, `certificate` |
| Submit | `POST /v1/company/vat_review` with the returned `id` and `action=submit` | `pending` after all objects arrive |
| Withdraw | Same endpoint with `action=withdraw` and the current `id` | Cancels review and requests deletion |

Send file descriptors only to OpenFatture. Each descriptor has a slot, MIME type, byte count and lowercase SHA-256 hex digest. Include the current `profile_version` and `acknowledge: true` only after reading the notice. With `proof=manual`, include `vat_number` as an 11-digit string, preserving leading zeros. There are up to six starts per company per UTC day. Respect `Retry-After` on HTTP 429.

For each signed form, verify the exact configured inbox origin. POST multipart fields unchanged, with the file last and a generic filename. Omit cookies, authorization and OpenFatture headers. Reject redirects. If an upload is interrupted, read the current status before retrying. When `can_withdraw` is true you can discard the current files, even after the profile changes. Withdraw an unfinished upload before starting again. An expired, declined or changed request needs fresh evidence. An approved request leaves live mode inactive until the separate channel activation.

## From test mode to your first live invoice

The owner can use this workflow once the operator activates the direct channel for the VAT number. It covers the personal RF19 flow. For an activated S.r.l. or S.r.l.s., follow the [company guide](/docs/en/guides/srl/) for series, advances, additional regimes and adjustments.

1. If you have more than one business, choose which one to invoice from. After activation, **Home** shows the yearly summary and recent invoices. Check the business and VAT number next to **SdI sending enabled**. The app checks your access each time you sign in.
2. Compare the year, series and next number with the last invoice issued, including invoices from any previous service. Resolve any uncertainty before numbering. Create the live customer and draft for a genuine transaction. Practice customers, numbers and invoices stay separate.
3. For an ordinary `TD01` invoice, check the preview, totals and customer delivery address. Choose **Finalize…** and review the details before choosing **Assign number**. This reserves a real number. Transmission is still pending your decision.
4. Choose **Review and send…**. Check the supplier, customer, delivery address, number, date and total. **Send to SdI** starts transmission. Once you see **Sending**, choose **Go to invoice list** or close the browser. OpenFatture continues sending and receiving notices in the background.

## Your workspace after activation

The same business opens with **SdI sending enabled** when you sign back in. Practice data stays separate. **Profile** lets you change settings for new invoices. Verified identity details remain locked. Use **Catalogue** for reusable lines and **Customers** for recipients. Manage access in **Team** and keys in **Developers**. **Studio** shows summaries for activated businesses you can access.

## Track an invoice after sending

**Awaiting outcome** means SdI has received the file. Delivery to the customer still needs confirmation. **Invoices** updates while the visible page has pending submissions and checks again when you return. Select **Refresh** to check immediately or **Filter invoices** to search by date or status. Open an invoice for the attempt history and any delivery, non-delivery or rejection notice.

If the profile changes, return to verification. If the response is lost, reopen the same invoice and check the outcome before retrying. Avoid a duplicate send or a manual upload of the same XML.

## Review a stalled or uncertain transmission

In **Invoices → Follow-up** inspect the file, SdI ID, current attempt and elapsed time. The queue includes rejections, provider refusals, evidence conflicts and unknown outcomes. Pending submission enters the queue after 30 minutes from the scheduled time or current phase. A submitted attempt enters it after five days pending an outcome. These are operational reminders. An overdue record alone does not establish a failure.

1. With invoice read permission, list `GET /v1/transmission_exceptions`. Filter by `invoice=inv_…` or `reason=unknown_outcome`. Follow `next_cursor` even if a page is empty. The query also covers invoices issued before the queue existed.
2. Open `GET /v1/transmission_exceptions/{id}` and compare `attempt_state` with `invoice_status` and `fiscal_issuance`. Inspect the invoice’s transmission history for earlier attempts or conflicting evidence. A direct attempt with `receipt_link_available: true` has an authenticated receipt route under `/v1/invoices/{invoice}/transmissions/{attempt}/files/receipt`.
3. Choose **Take responsibility** or send `POST /v1/transmission_exceptions/{id}/acknowledge` with both versions from that read, for example `{"invoice_version":4,"attempt_version":2}`. An integration needs `transmissions:write` and invoice read access. The same caller can safely repeat the request for unchanged evidence. On `409` retrieve the current record before acting.
4. An acknowledged case stays in the queue. An acknowledgment leaves the attempt, alarms and fiscal status untouched. A later receipt can clear it or introduce new evidence requiring review. An old link still reports the attempt and its last acknowledgment. Subscribe to `transmission_exception.acknowledged` for ownership changes and `invoice.*` outcomes individually in [Webhooks](/docs/en/api/webhooks/).

For an ambiguous handoff, check the original identifier and receipt before taking any further action. Neither acknowledgment nor webhook replay resends an invoice.

## Tell the customer about an MC

An MC means the issued invoice is available in the customer’s reserved area. Inform the customer promptly outside SdI. A direct copy can accompany the explanation. Follow the [Agenzia delle Entrate instructions for failed delivery](https://agenziaentrate.gov.it/portale/documents/20143/4838631/Schema-provvedimento-FE_testo%2Bcoordinato-def.pdf/f4d6c274-8719-aaa2-64b9-75b324f0111a#page=4). Keep the evidence of this separate contact. Avoid sending the invoice to SdI again.

In **Invoices → Follow-up**, `customer_notice` marks an outstanding contact. Acknowledgment assigns the work. Preparing a [courtesy copy](/docs/en/api/communications/) leaves it outstanding. After informing the buyer, record the contact against that exact attempt.

Open **Customer contact after non-delivery** on the invoice. Check the attempt and SdI identifier, choose the channel and date, then select your privately retained proof. The browser computes SHA‑256 on your device. Only the digest accompanies the declaration. Confirm after informing the buyer. To correct a mistaken report, pick a reason and withdraw it. Both entries stay in the history and the case reopens. If the connection drops, reload the history before trying again.

1. With `invoices:read` and `communications:read`, [read the journal](/docs/en/api/operations/list-customer-notices/) at `GET /v1/invoices/{id}/transmissions/{attempt}/customer_notices`. Use the numeric attempt. Check `sdi_id`, availability date, company, invoice and mode. Contact history is newest first. Follow all cursors.
2. With `invoices:read`, `communications:write` and `transmissions:write`, [POST to the same path](/docs/en/api/operations/record-customer-notice/) only for `status: "needed"`. Copy `version`, `previous_sha256` and `review_sha256` from the latest header. Use a date between the availability date and today in Rome. Replace both example hashes. The evidence digest is for the contact record held privately. Neither the invoice nor the SdI receipt shows that the customer was informed.

```json
{
  "action": "record",
  "method": "pec",
  "notified_on": "2026-12-07",
  "availability_explained": true,
  "evidence_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "version": 0,
  "previous_sha256": null,
  "review_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "reason": null
}
```

3. The first write returns 201. An identical retry by the same caller at that position returns 200. For 409, refresh and check the contact history before making a decision. A report clears this contact task and leaves `not_delivered` in the invoice and monthly report. `reported` is a first-party declaration. OpenFatture sends no message and does not verify delivery.
4. To correct a mistake, read the current header, set `action` to `withdraw`, `method`, `notified_on` and `evidence_sha256` to `null`, `availability_explained` to `false` and `reason` to `wrong_recipient`, `not_reached` or `incorrect_record`. This reopens the task and retains the original declaration. If `status` is `unavailable`, review the receipt with the operator before any further action. A conflicting notification always takes priority.

## Before the first send

Have the operator verify the company, VAT number, tax code and mandate. Confirm the selected `cmp_…` and the live profile. The channel operator is the transmitter. Your company remains the supplier. Use the **customer’s** delivery details on outgoing invoices. The company’s own [receiving address](/docs/en/guides/self-hosting-and-sdi/) is separate.

Use one [company key](/docs/en/api/keys/) per job. A company key supplies its company and mode. With an interactive session, set `OpenFatture-Company` and `OpenFatture-Mode: live`. The dashboard exercises use test mode.

| Task | Minimum scope for a company key |
| --- | --- |
| Draft a document | `invoices:write` |
| Number a draft | `invoices:issue` |
| Dispatch an approved, finalized ID | `invoices:send` |
| Read an attempt and download the transmitted file or receipt | `invoices:read` |
| Read incoming files | `received_invoices:read` |

A send-only key cannot read invoices. An agent key cannot independently approve a live send. Existing read presets exclude supplier invoices. Review employee and integration grants before activation.

## Which schema applies on 11 January 2027?

The [20 November release](https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/) preserves compatibility with earlier XML. Keep `versione="FPR12"` for ordinary B2B files and `versione="FPA12"` for public administrations. Both retain the `/fatture/v1.2` namespace. Select the validation rules by the **SdI reception day in Europe/Rome**. A December invoice sent on 11 January uses the January rules.

| SdI reception | Format rules | SdI | Controls | Ordinary XML | Simplified XML |
| --- | --- | --- | --- | --- | --- |
| Through 10 January 2027 | 1.4 | 1.8.4 | 2.0 | 1.2.3 | 1.0.2 |
| From 11 January 2027 | [1.5](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf) | [1.8.5](https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf) | [2.1](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf) | 1.2.4 | 1.0.3 |

Individuals in the Italian flat-rate scheme continue to use **RF19**. The new **RF21** code is reserved for eligible third-sector organisations under article 86 of Legislative Decree 117/2017. OpenFatture can check such XML. The ordinary RF19 issuer never switches to RF21. The [tax regime table](/docs/en/reference/codes/regime-fiscale/) shows the revised references for RF13 and RF19.

To test a file without sending it, call [POST /v1/fatturapa/validate](/docs/en/api/operations/validate-fatturapa/) with the same `xml`, `adapter: "sdi-direct"` and each of the two `send_date` values `2027-01-10` and `2027-01-11`. Inspect `rule_set`, `schemas[]` and `issues[]`. Valid RF19 XML can pass on both dates. RF21 fails the earlier schema with `00200`. If a delivery window spans the change, every applicable schema must pass.

The live channel handles ordinary B2B XML. Standalone validation also accepts PA (`FPA12`) and simplified (`FSM10`) XML. For an incoming file, the receiver records the arrival instant so a later queue replay checks the same day. See the [Revenue Agency specification](https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_) for the B2B process and control `00460`.

## Dispatch and follow one invoice

1. [Validate and finalize](/docs/en/api/invoices/) after checking the version, amount and company. Choose direct transmission **before** downloading the live canonical XML. A manual export prevents the same file from being queued through this API.
2. Only after explicit business approval, call [POST /v1/invoices/{id}/send](/docs/en/api/operations/send-invoice/) with `{}` for a finalized document. Supply `If-Match` when you have its version and `expected_total` for the amount check. Using `finalize: true` on a draft also needs `invoices:issue`. Never include `test_scenario` in live mode.
3. Save the invoice ID, attempt number and `Request-Id`. A `200` response with `submitting` means the request was queued. Poll [GET /v1/invoices/{id}/transmissions](/docs/en/api/operations/list-invoice-transmissions/) with backoff. Preserve `sdi_id` as a string.
4. After a timeout, read the existing invoice and attempts. Keep your own unique business reference. An idempotency key cannot make two independent invoices equivalent. Never submit the same file through a second channel to resolve uncertainty.

| Observed state | Action |
| --- | --- |
| `queued`, `submitting` or `submitted` | Wait for an outcome. A synchronous SdI ID alone does not confirm delivery. |
| `reconciling` or `sdi.operator_alarm: true` | Stop automatic retries. The request may have reached SdI. An authenticated receipt can resolve it even if the HTTP response was lost. Escalate with request, invoice and attempt IDs. |
| `delivered` · RC | Save the original and signed delivery receipt. |
| `not_delivered` · MC | Record the availability date, inform the customer and avoid a duplicate send. |
| `rejected` · NS | Inspect every error. [Correct the same invoice](/docs/en/guides/invoice-lifecycle/) and review before a new attempt. |
| `transmission_failed` | Inspect `issues`, `provider_state` and the alarm flag. Resolve the cause and confirm that a retry is safe. |

See the [Revenue Agency guide to checks and delivery](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html). OpenFatture’s downloadable files do not provide statutory digital preservation.

## Download the exact sent file or receipt

Open **Attempt times and evidence** on the relevant attempt. After a rejection, use **Download rejected XML** for that attempt and **Download submitted XML** for the corrected RC or MC attempt. Each notification stays with its own file. These controls read the archive without performing a canonical XML export that can bind the number.

Each attempt in `GET /v1/invoices/{id}/transmissions` includes `evidence`. This separates the start of direct handoff (`dispatch_started_at`), provider acceptance (`provider_accepted_at`), observation of the SdI acknowledgment (`sdi_acknowledged_at`) and observation of the outcome (`outcome_observed_at`). A `null` time was never observed or recorded. This can happen on older attempts or when the outcome arrives before the synchronous reply. Use `delivered_at` or `available_at` separately for delivery or availability.

`evidence.files` describes the matched live archive pair. Compare each file’s name, type, byte count and SHA-256 digest. If the pair is missing or these differ, review the attempt before using the files. Object availability is checked when requesting a link.

After a verified RC, MC or NS use [GET /v1/invoices/{id}/transmissions/{attempt}/files/{kind}](/docs/en/api/operations/download-transmission-file/). Use the numeric attempt number. Choose `invoice` for the transmitted bytes or `receipt` for the signed outcome. Check `artifact`, which marks rejected invoice bytes as `rejected`. The prepared XML can differ from the canonical export in its transmitter fields.

The response contains a private, five-minute `url` and `sha256`. Download with a separate GET without credentials. Keep the link and file contents out of logs. Request a fresh link on expiry and compare the digest before importing. A file can return `404` while awaiting a verified outcome.

## Supplier invoices and notices in the app

With **SdI sending enabled**, choose **Supplier invoices**. The list shows files delivered to your VAT number in reverse chronological order, with the SdI ID and delivery time in Rome. Choose **Refresh** to return to the newest delivery. Expand **SHA-256 checksum** for comparison with the saved file. **Download XML** retrieves the supplier’s original file. An empty inbox can also mean that an earlier delivery address is still registered.

For a notice about an invoice you sent, open **Invoices**, select that invoice and find the corresponding transmission attempt. **Download SdI notice** appears for a confirmed delivery, failed delivery or rejection with a matching signed notice. It retrieves the notice attached to that attempt. It cannot issue or resend a document.

The browser checks the selected owner and business on each download. If access changes, check the selected business and sign in again. Keep the downloaded files private.

## Verify where supplier invoices go

Open **Supplier invoices → Where supplier invoices arrive**. In the active workspace the owner can select the result and date, choose the saved proof (up to 10 MiB) and submit its digest. The file stays on the device. **Previous portal checks** shows who recorded each observation and when.

Check the [receiving route](/docs/en/api/operations/retrieve-receiving-route/) before switching providers. Send both the company and mode with a session, or use a scoped non-agent operational key with `company:read` and `received_invoices:read`. Treat the response as private.

1. Compare `profile_vat_number` with the buyer. Test mode returns `simulation` and hides all production observations, evidence and codes.
2. In production, `ready` means an active verified buyer claim and a configured channel. Check `effective_vat_number`, `recipient_code`, `verified_at`, `activated_at` (activation or latest resumption) and `activation_evidence_recorded`. The code identifies a shared channel. These checks do not prove delivery, uninterrupted service or portal registration.
3. Independently check the address for the same VAT number in **Fatture e Corrispettivi**. SdI uses a registered delivery address where present. See the [Agenzia’s technical routing rules](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=27). Keep the previous inbox and receipt channel monitored during migration.

A direct owner in a live session can [record an observation](/docs/en/api/operations/record-receiving-registration/). Use `registered` only for an exact match, `elsewhere` for a different address and `none` for no registration. Always echo the expected OpenFatture code and current `route_token`. Supply `portal_reviewed: true`, VAT number, the date checked in Rome and the lowercase SHA-256 of your locally retained proof. Keep the file, the other provider’s address and portal credentials out of the request. This entry never changes the registration or the routing of any document.

`unknown` means no observation yet. `stale` calls for a new check, for example after suspension and resumption. An owner or administrator can [review previous entries](/docs/en/api/operations/list-receiving-registrations/). Repeat the identical latest request after a lost response. On `409 receiving_route_changed`, read the route again and compare the latest observation before recording another.

## Read incoming invoices without writing

The operator must verify the assigned seven-character B2B channel code. OpenFatture matches the delivery metadata to that code and the buyer VAT number to one verified company. Unknown buyers, mismatches and unsupported containers stay out of tenant lists for operator review. This workflow supports ordinary FPR12 XML. It excludes P7M, ZIP, simplified invoices and PA-specific outcomes.

Use [GET /v1/received_invoices](/docs/en/api/operations/list-received-invoices/) and [GET /v1/received_invoices/{id}/xml](/docs/en/api/operations/download-received-invoice/). Each `rin_…` identifies one file, potentially with multiple bodies. Deduplicate by company and file ID. Follow `next_cursor` with the same company and mode. Repeat recent pages to allow for index lag.

This Node.js example checks the first file on one page. Provide a server-side `OPENFATTURE_READ_KEY` scoped only to `received_invoices:read`. An empty page leaves the example silent.

```js
import { createHash } from 'node:crypto';

const token = process.env.OPENFATTURE_READ_KEY;
if (!token?.startsWith('of_live_')) throw Error('Expected a live read key');

async function read(path) {
  const response = await fetch('https://api.openfatture.com/v1/' + path, {
    headers: {
      Authorization: 'Bearer ' + token,
      'OpenFatture-Version': '2026-12-01',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('HTTP ' + response.status +
    ' · ' + response.headers.get('request-id'));
  return response.json();
}

const page = await read('received_invoices?limit=10');
const file = page.data[0];
if (file) {
  if (file.livemode !== true) throw Error('Mode mismatch');
  const link = await read('received_invoices/' + encodeURIComponent(file.id) + '/xml');
  const url = new URL(link.url);
  if (link.artifact !== 'received' || url.protocol !== 'https:' ||
      url.username || url.password || link.sha256 !== file.sha256) {
    throw Error('Unexpected artifact');
  }
  const download = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  if (!download.ok) throw Error('Download failed');
  const bytes = Buffer.from(await download.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw Error('Integrity check failed');
  }
  console.log({ verified: true, bytes: bytes.length });
}
```

## Troubleshooting

| Response | Check |
| --- | --- |
| `403 live_credentials_required` or `403 live_mode_not_activated` | Check the key’s mode, selected company and activation. |
| `409 live_transmission_unavailable` | The operator must check the verified identity and direct binding. |
| `409 invoice_exported` | Check the manual delivery history before doing anything else. |
| `409 transmission_in_progress` or `409 transmission_awaiting_operator` | Read the attempt and wait for reconciliation. Never create a replacement to bypass the hold. |
| `410 artifact_unavailable` | Request operator assistance with the evidence reference. |

For metadata, individual invoice bodies, simulation and purchase approval, see [Review supplier invoices](/docs/en/api/purchases/).
