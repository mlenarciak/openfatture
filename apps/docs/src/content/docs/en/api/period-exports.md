---
title: Reconcile a month
description: Prepare a reproducible report for an accountant, trace the documents behind each balance and independently check the figures.
sidebar:
  order: 4.9
---
In **Open items → Monthly reports**, choose a month and select **Prepare report**. Review the questions, expand the document list and sample a few originals. **Download JSON** saves the exact version you reviewed. Store it privately with a separate copy of the full SHA-256 digest. The report contains counterparty names, document references and internal posting references.

The month stays open. After a late delivery, approval or correction, prepare another report. Identical content returns the same saved version. A different view gets a new ID and digest. An invoice or supplier link shows the current source, which can differ from a saved report.

To review payment matches, prepare a [separate reconciliation file](/docs/en/api/statement-exports/) against the saved ID and digest. Statement access is an additional permission.

## What counts

- Periods use Europe/Rome. The cutoff is the last day of the selected month or today, whichever comes first. The report uses what is known at export time. An approval today for an invoice dated last month can change a new report for last month. Keep both versions.
- The four document groups show **this month’s** positive amounts separately. For net sales, add invoices and debit notes and subtract credit notes. Compare `document_total` to taxable amount plus VAT. Use `payable` for balances. Withholding can make these differ. Sales have a VAT breakdown. For supplier VAT detail use the original XML.
- `documents` includes earlier issued sales, issued credits, debit notes and approved supplier documents through the cutoff. This lets you recompute the opening balance. A transmission pending an outcome or rejected by SdI stays out of sales. A confirmed non-delivery is included and flagged. A disputed or unconfirmed credit cannot settle an invoice. Unlinked credits are reported separately.
- `payments` uses the recorded payment date. A reversal subtracts its positive amount. `holds` uses the date recorded in Rome. A hold or missing due date is visible without removing the balance. Aging uses the balance still open at the cutoff. Overdue, undated and held amounts can overlap. Do not add them together.
- `received` contains routed files through the cutoff, plus files for included purchases. Follow the file ID, body index, latest review and hashes back to [supplier evidence](/docs/en/api/purchases/). A missing or unreadable body can require a file-level review. `attempts` lists attempt versions, prepared digests and notification references for included dates, including failed attempts. Reopen an invoice’s transmission history to inspect available evidence.
- `history` is a separate checkpoint of the [imported journal](/docs/en/api/history/). Imported totals are excluded to avoid counting the same transaction twice. This report does not file a return, close an accounting period, replace your general ledger or provide statutory preservation.

## Prepare and download by API

Use an owner, administrator, accountant or company key with **all** of `exports:read`, `invoices:read`, `received_invoices:read` and `collections:read`. The accountant can prepare reports without payment or issuance rights. The following example uses a server-side **test** key, Node.js 22+ and a private folder. Use a past or current month.

```js
import { writeFile } from 'node:fs/promises'
const key = process.env.OF_TEST_KEY
if (!key?.startsWith('of_test_')) throw Error('OF_TEST_KEY')
async function api(path, body) {
  const res = await fetch('https://api.openfatture.com/v1/period_exports' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + key, 'OpenFatture-Mode': 'test',
      'OpenFatture-Version': '2026-12-01',
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}
const saved = await api('', { period: '2026-12' })
if (!/^pex_[0-9A-HJKMNP-TV-Z]{26}$/.test(saved.id) || saved.livemode !== false) throw Error('scope')
const file = await api('/' + saved.id)
if (file.id !== saved.id || file.company !== saved.company ||
    file.livemode !== false || file.sha256 !== saved.sha256) throw Error('mismatch')
await writeFile(saved.id + '.json', JSON.stringify(file), { flag: 'wx', mode: 0o600 })
console.log(saved.id, saved.sha256)
```

`POST /v1/period_exports` returns 201 or 200 for identical content. Use `GET /v1/period_exports?period=2026-12` to find earlier IDs, keeping the filter fixed and following `next_cursor` through empty pages. `GET /v1/period_exports/{id}` returns the report and its header. A changing ledger can give 409. Review current balances and try again. A future month or an oversized ledger returns 422. Limits are 15,000 primary rows, 32 MiB of source data across the company and mode and 3 MiB of report content. The operation fails instead of publishing a partial report. Working files expire after 90 days in test and 400 in live. A missing or corrupt copy gives 410. Retain the downloaded original yourself.

## Verify without network access

Download [period-close.mjs](/docs/examples/period-close.mjs). No dependencies or credentials are needed. Supply the saved digest from a trusted source separate from the JSON. Replace the sample filenames. The optional last argument compares closing positions with a previous version for the same company, mode and period.

```bash
node period-close.mjs report.json "$EXPECTED_SHA256"
node period-close.mjs revised.json "$REVISED_SHA256" report.json
```

The tool checks SHA-256 over `report` encoded as UTF-8 compact JSON, object keys sorted recursively, array order preserved. It also recomputes document totals, payment reversals, credits, aging and both balance equations in cents. A checksum stored only inside a file cannot establish who supplied it. Validate the earlier file separately against its own trusted digest.

For each side, **opening net + new charges − credits applied − payments + reversals = closing net = remaining − excess**. For a €122 invoice with a €61 [payment](/docs/en/api/collections/) and a €61 confirmed credit, the remaining balance is zero. A pending credit leaves €61 open. A supplier file still awaiting review remains a question and contributes nothing to approved purchases.

Compare issued and received originals with the [preservation evidence journal](/docs/en/api/preservation/) before changing services.

## Give the customer a portable copy

The report covers the operating books through the cutoff, including earlier activity. Prepare a final report again after late receipts. Keep the approved report ID and SHA-256 separately. A company can still collect its own files after [disconnecting an app](/docs/en/api/apps/).

Download matching copies of [handover.mjs](/docs/examples/handover.mjs) and [period-close.mjs](/docs/examples/period-close.mjs) into the same folder. Run with Node.js 22+ on a private filesystem that supports Unix permissions. Start with a synthetic company. Use a short-lived operational key issued directly to that company with exactly `exports:read`, `invoices:read`, `received_invoices:read` and `collections:read`. Supply `OF_API_KEY` from a secret manager. The script refuses keys with extra permissions, app-managed keys and agent credentials. Replace the sample company and set the report variables before running.

```sh
umask 077
export OF_COMPANY=cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB
export OF_MODE=test
export OF_ORIGIN=https://api.openfatture.com
node handover.mjs collect ./copy-01 "$REPORT_ID" "$REPORT_SHA256"
```

Use `OF_MODE=live` only with the intended company’s production key and a production report. For local tests, the origin can be an HTTP loopback address at `127.0.0.1`. The collector uses GET requests. It verifies the report and accounting totals first. It retrieves each available reconciled direct invoice and RC, MC or NS, plus incoming originals and metadata. It never requests the working sales XML. Temporary storage links use a separate request without API credentials. Sandbox sales do not have a production receipt pair.

Store the printed `manifest_sha256` independently. Revoke the temporary key. Restore the directory on the receiving side with private permissions and run this check without network access or credentials.

```sh
node handover.mjs verify ./copy-01 "$REPORT_SHA256" "$MANIFEST_SHA256"
```

`report.json` holds the full monthly export. `manifest.json` maps invoice and attempt, or received file and part, to `files/<sha256>.bin`. Identical bytes are saved once. The verifier reconstructs the expected list from the report. It checks every digest, rejects extra or missing files and requires private directories and files. Protect the entire package including the report. Agree on a secure transfer with the customer separately.

- **Exit 0** means the operating files matched, with no report exceptions or separate history entries.
- **Exit 2** keeps a verified package for review. Check `gaps`, the item reasons, report exceptions and the separate [imported history](/docs/en/api/history/). A missing pair, a pending result, no verified files or a missing due date can require follow-up.
- **Exit 1** means a bad input, access failure, interrupted collection or failed integrity check. Do not rely on partial files. Resolve the cause and collect into a new directory.

Keep the [preservation records](/docs/en/api/preservation/), provider packages and [bank comparison](/docs/en/api/statement-exports/) separately. This check covers the frozen report and its evidence. It cannot certify legal preservation or prove that every external source was included.

## Check a category change

In the document list, **Category at export** shows the decision saved with that report. After a correction, prepare another report for the same month to compare both versions. Open [Supplier invoices](/docs/en/api/purchases/) for the current category history.

When an approved purchase has a cost category history, `report.classifications` contains the full sequence observed at export for the included purchases. An older or unclassified purchase can have no entry. A reopened category appears under `supplier_classification`. The original, supplier approval, payable and earlier snapshots stay intact.

The offline check verifies the source links, category sequence, record digests and open questions. Its `purchase_costs` groups purchases dated in the selected month, including `unclassified` and `review`. When comparing two reports, `change.purchase_gross` shows the document-total difference by category. A reallocation can move gross cost between categories without changing cash. See [purchase review](/docs/en/api/purchases/).
