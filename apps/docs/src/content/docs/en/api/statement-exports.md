---
title: Close with statement evidence
description: Pair a frozen monthly report with a separate record of matched payments, cross-month differences and unresolved bank entries.
sidebar:
  order: 4.93
---

The [monthly report](/docs/en/api/period-exports/) records what customers owe and what you owe suppliers. A separate reconciliation file shows which payments you matched to [imported statements](/docs/en/api/statements/). You can share the monthly report without disclosing bank entries.

**Check completeness with the original statements.** OpenFatture sees only entries you imported. A zero residual can mean a missing file. Compare each account, date range, row count and total to the source. Keep a note of uncovered accounts, cash payments and other differences. `bank_coverage_verified` always stays `false`.

## Review in OpenFatture

In **Open items → Monthly reports**, open the saved report for the right company, mode and month. Under **Statement reconciliation** select a saved version or confirm a new snapshot. Only owners, administrators and accountants with the required reads can use this panel. Opening a month alone does not create or fetch a reconciliation.

Read the two columns separately for money in and money out. Expand the outstanding and set-aside rows for dates, account aliases, payment and movement identifiers. Excluded and cancelled rows do not count toward outstanding cash. Compare with the original bank statements, including every account and day. Download both JSON files and keep their verified digests separately. Match changes may produce a new version while the monthly report stays the same.

## Pair the files

1. Save a monthly report. Keep its `id`, `sha256` and cutoff (`through`). Use one company and mode throughout. All three reconciliation operations require `exports:read`, `statements:read`, `collections:read`, `invoices:read` and `received_invoices:read` together. An accountant can prepare the files without permission to post or match payments.
2. Send the exact monthly ID and digest to `POST /v1/statement_exports`. Use your own values in place of the fictional example.
3. Save the returned header and download `GET /v1/statement_exports/{id}`. The file's `period_export` and `period_sha256` must match the monthly file. Verify each `report` against its own trusted digest using UTF-8 JSON with recursively sorted keys and no spaces. Keep both files privately and both digests separately.
4. To compare observations, list `GET /v1/statement_exports?period_export=pex_…`. Follow `next_cursor` through empty pages. The order is descending ID. Compare `created` timestamps and actual changes before selecting a version.

```json
{
  "period_export": "pex_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "period_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

The first observation returns `201`. An identical report returns `200` and the existing ID. A new match or correction can produce a different file for the same close. Earlier files stay unchanged. No journal is locked.

## Explain a difference

A €40.50 outflow matched for €10 to a December payment and €30.50 to a January payment has no unmatched amount. December records €10 in `debit.within_month` and €30.50 in `debit.other_payments`. January records that €30.50 under `debit.other_movements`. Count each side using its own date.

- `credit` means inflow and `debit` means outflow. A supplier refund is an inflow. In each direction, `movements` use bank dates and `payments` use posting dates. Monthly amounts run from the first of the month through the monthly file’s Rome cutoff.
- On both sides `amount = matched + remaining + set_aside`. The residual includes partial and wholly unmatched entries. Excluded movements and both postings of a clerical correction count as set aside. A real return is a separate opposite-direction posting and preserves the original links.
- `within_month + other_payments` equals matched movements. `within_month + other_movements` equals matched payments. Released allocations contribute zero. `previous_movement_remaining` and `previous_payment_remaining` describe outstanding older rows at the time of this observation.
- The file includes earlier entries through the cutoff and all later entries linked by an adjustment, release or reversal, including indirect links. `later_movements` and `later_payments` count those later rows. They support verification of the full histories. Unrelated later rows stay out of the file.
- Match records carry the original movement and payment versions, decision, actor and digests. The same row advances both histories on allocation or release. Check both versions before interpreting the latest residuals.

## Verify the pair offline

Download [statement-close.mjs](/docs/examples/statement-close.mjs), [statement-close.mts](/docs/examples/statement-close.mts) and [period-close.mjs](/docs/examples/period-close.mjs) into one private folder. Keep both statement files with their different extensions. Use Node.js 22.24 or newer. No packages, network or API key are needed.

Save the two complete download responses as `monthly.json` and `statement.json`. Set `MONTHLY_SHA256` and `STATEMENT_SHA256` to the two separate digests you retained at preparation. Run this in the folder.

```sh
node --experimental-strip-types statement-close.mjs monthly.json "$MONTHLY_SHA256" statement.json "$STATEMENT_SHA256"
```

The script checks the monthly arithmetic, binds the two files, reconstructs historical balances and verifies that allocations and releases occur in both journals. It prints aggregate totals without customer or payment references. Exit code `0` means those checks passed. Code `1` means the pair could not be verified and `2` means the arguments are incomplete or malformed. Restore a trusted copy on failure. Recomputing a new digest from a suspect download would lose the independent comparison.

## Recover a failed close

If a payment dated through the cutoff has changed or the monthly digest differs, expect `409 period_changed`. The API also rejects a journal that changes between two consistent reads. Check the original file, reload the records and prepare a fresh close when the postings changed. Other monthly amounts remain those of the selected monthly file.

A pass can read 15,000 primary records and 32 MiB, including indexes and later entries. The canonical report is limited to 3 MiB. `422 period_too_large` stops the export without truncating it. A shorter date range may still exceed the source limit. Working copies expire after 90 days in test and 400 days in production. A missing or corrupt copy returns `410`. An identical rerun can restore the working bytes when the same sources are still available. Keep your own originals and reports.
