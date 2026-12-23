---
title: First sale in a hosted sandbox
description: Issue a synthetic €122 invoice with curl, TypeScript or PHP. Simulate delivery, a failed delivery and rejection, then recover a lost response.
sidebar:
  order: 0.9
---
Use the S.r.l. developer sandbox to take one synthetic sale through the hosted API. The simulator returns an outcome and records a test number. Nothing goes to a customer or SdI. For an offline exercise without a hosted account, use the [local RF19 pilot](/docs/en/api/quickstart/).

Before writing, [check the test effects and limits of each operation](/docs/en/api/testing/).

## Prepare the key

1. During onboarding choose the developer path and the **Limited company** preset. Select **Open the API example** for that sandbox. The same shortcut appears on the home page until you create your first invoice. You can reopen the example any time under **Developers → Send your first test invoice**. An ordinary business with a test profile cannot run this exercise.
2. Select **Prepare a test key**. Review the company, test environment, 30-day expiry and `company:read`, `invoices:write`, `invoices:issue` and `invoices:send`. Writing includes reading invoices. The scripts reject extra permissions except explicit `invoices:read`. They also reject agent, account, management and live credentials.
3. Generate and save the secret in a password manager. It appears once. Use a private machine with trusted certificate roots and a private folder outside any web server. Keep command tracing, terminal recording and HTTP debug logging off.

## Download one example

| File | Run in a local terminal | Requirements |
| --- | --- | --- |
| [Bash and curl](/docs/examples/first-sale.sh) | `bash first-sale.sh` | Bash, curl, jq |
| [TypeScript](/docs/examples/first-sale.mts) | `node --experimental-strip-types first-sale.mts` | Node.js 22.12+ |
| [PHP source](/docs/examples/first-sale.php.txt) | `php first-sale.php` | PHP 8.1+ CLI with HTTPS streams. Save as `first-sale.php`. |

These are standalone examples. Inspect the downloaded file first. The console builds a Bash command with your company ID and a fresh reference, without the secret. Save that command for retries. Run it in the download folder, then paste the key at the hidden prompt. For a manual run replace `cmp_REPLACE_ME`, make the reference unique and substitute the appropriate last command.

```bash
(
  set +x
  IFS= read -rs -p 'OPENFATTURE_API_KEY ' OPENFATTURE_API_KEY || exit 1
  echo
  export OPENFATTURE_API_KEY
  export OF_COMPANY=cmp_REPLACE_ME
  export OF_REFERENCE=demo-20261223-001-RC
  export OF_OUTCOME=RC
  bash first-sale.sh
)
```

Use `demo-` followed by 6–48 letters, digits or hyphens. The command keeps the variables in a subshell. The example uses `https://api.openfatture.com/v1`, requests test mode explicitly and refuses redirects.

## Check the result

In the example, select **Check test invoices and outcomes** to open the list for the same sandbox. Returning to the example does not send anything or create a credential.

The client checks `/me`, `/company` and `/company/profile?mode=test` before writing. It previews €100 plus €22 VAT, checks the totals and saves the draft. Only a version 1 draft with the same review hash, reference and amount can advance to `/send`. The client sends `If-Match: "1"`, `finalize: true` and the expected hash and amount. It polls up to ten times.

| `OF_OUTCOME` | Expected `status` | What to inspect in Invoices |
| --- | --- | --- |
| `RC` | `delivered` | Delivery receipt |
| `MC` | `not_delivered` | Delivery issue and follow-up |
| `NS` | `rejected` | Simulated error `00423` and correction path |

Check `livemode: false`, `total: "122.00"`, the reference, invoice ID and number. `outcome` is the requested scenario. `status` reports the observed state. For `submitting` or `submitted` you can leave the page. Return to the invoice or read `GET /v1/invoices/{id}` later. A pending result never warrants another send.

## Rehearse a retry

- Run the same command with the same key twice within 72 hours. The draft and send use separate `Idempotency-Key` values derived from the reference. Verify one invoice, one number and one attempt. On a connection loss, check the invoice before an identical retry. Follow the [retry rules](/docs/en/api/invoices/) for conflicts or a changed document.
- After 72 hours or a key change, look up `GET /v1/invoices?client_reference_id=…` and check the attempts before proceeding. Never change the reference to recover a missing response.
- For a **new** exercise, choose a different outcome or request a fresh reference. The console supplies a separate reference per scenario. When running manually change the reference too. Compare the three outcomes using the [simulator guide](/docs/en/api/sandbox/).
- Revoke the [test key](/docs/en/api/keys/) when finished. Do not send secrets, request headers, personal information or invoice files with a support request. Share the client, the step, the HTTP status and an available request ID.
