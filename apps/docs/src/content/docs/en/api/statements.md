---
title: Bank statement entries
description: Import posted EUR movements without uploading your statement, duplicating rows from overlapping files or recording another payment.
sidebar:
  order: 4.82
---

A statement entry says what appeared on a bank account. A [payment](/docs/en/api/collections/) records cash against a specific invoice or purchase. Importing an entry leaves open balances, credit notes and reminders unchanged. These endpoints have no bank connection and cannot transfer money.

To keep matching evidence with a monthly close, [save both files and verify their digests](/docs/en/api/statement-exports/).

If an upstream application reads bank data, [rehearse a consent expiry offline](/docs/en/api/testing/#rehearse-expired-bank-consent) before importing statements. Use only the supplied synthetic files.

## Grant access deliberately

The statement journal spans both sides of the business. Use all four company permissions together.

| Task | Statement permission | Other required permissions |
| --- | --- | --- |
| Review | `statements:read` | `collections:read`, `invoices:read`, `received_invoices:read` |
| Import | `statements:write` | `collections:read`, `invoices:read`, `received_invoices:read` |

Write includes read for that resource. Owners and admins can import. Accountants can review. A staff member needs an explicit scoped grant, even if they previously had unrestricted member access. Approval of invoices alone gives no access. Choose a scoped operational key for one company. Account keys, agents and legacy unrestricted keys cannot use these routes.

## Rehearse an import

Use a test company with synthetic data. Pick one short, stable alias per bank account, such as `main`. Keep it across exports and applications. Changing aliases makes the entry look new.

1. Choose only **posted EUR** entries. Check the booking day, amount and direction against the statement. A credit adds funds and a debit removes them. Use a positive amount with exactly two decimal places. Dates after today in Rome are refused.
2. Compute `reference_sha256` over the exact UTF-8 bytes of a stable, opaque entry ID supplied by the source. Keep case and leading zeros. Two equal amounts on the same day may be different entries. If a stable ID is missing, resolve that ambiguity before importing.
3. Compute `evidence_sha256` over the original file bytes. Keep the private file and mapping. Send neither the source file nor the raw ID, bank details, names or payment descriptions. The example uses fictional fingerprints.
4. [Import one entry](/docs/en/api/operations/import-statement-movement/) with `POST /v1/statement_movements`.

```json
{
  "account": "main",
  "reference_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "evidence_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "date": "2026-12-01",
  "direction": "credit",
  "amount": "40.00",
  "currency": "EUR"
}
```

A new entry returns 201 and a `stm_…` identifier. The same account and reference within this company and mode return 200 on retry, even from another statement file. The first importer, source digest and booking are retained. The response always shows the current review state. A different amount, direction or booking day under that reference returns `409 statement_conflict`. Compare the files before continuing. Never invent another reference to clear a conflict.

## Verify the result

- [Read an entry](/docs/en/api/operations/retrieve-statement-movement/) with `GET /v1/statement_movements/{id}`. Verify company, mode, account alias and source reference. The review digest covers canonical JSON with `review_sha256` omitted.
- [List the month](/docs/en/api/operations/list-statement-movements/) with `GET /v1/statement_movements?period=2026-12&account=main&direction=credit&state=unmatched`. The month is based on the booking date. Entries are ordered by import ID descending. Keep the same filters and follow every cursor through empty pages.
- A new row starts with `matched: "0.00"` and its full amount in `remaining`. Compare counts and amounts separately by direction against your source. A partial import cannot prove account completeness. Repeat the same entries if a response was lost.

## Import in the workspace

Go to **Open items → Bank statement entries**. Enter the short alias, choose your private CSV and compare the company, mode, number of rows and both totals with the statement. **Check file digest and rows** shows the file fingerprint and the beginning of each hashed identifier. Editing the alias or selecting a new file clears your confirmation. In test, try the fictional CSV first.

Confirm only after verifying the preview. If you stop the import or navigate away, confirmed rows stay saved. An in-flight row may already have reached the server. Review the history, then select the same file and alias to recover. A conflict names the input line requiring investigation. The import counts distinguish existing entries and those whose original proof came from another file.

Under **Statement history**, filter by account, booking month, direction and matching status. Open **Source** to see the movement ID, both digests and importer. Accountants have the history without the import controls.

## Review a CSV offline

Download [the importer](/docs/examples/statement-import.mts), [the parser](/docs/examples/statement-file.mts) and a [fictional CSV](/docs/examples/statement-example.csv) together in a private directory. Use Node 22.24 or another version with built-in TypeScript stripping. Replace the company ID first. Preview needs no key or network.

```sh
export OF_COMPANY='cmp_REPLACE_ME'
export OF_MODE='test'
node --experimental-strip-types statement-import.mts preview main statement-example.csv
```

Expect **three entries, €74.00 in and €40.50 out**. Check the target business, mode, account alias and file digest. Totals cover this file, including any rows already imported. Copy the `confirmation` digest to a shell variable called `CONFIRMATION`. It binds the file bytes and parsed rows to this target. Changing even line endings requires another review.

For an import, set `OF_API_KEY` privately using a company key with the four import permissions. Set `OF_ORIGIN` to `https://api.openfatture.com` or leave it unset. An HTTP loopback origin at `127.0.0.1` is accepted only in test. Keep example data in test.

```sh
node --experimental-strip-types statement-import.mts import main statement-example.csv "$CONFIRMATION"
```

Each verified row prints its line number, saved ID and whether it was new. The final counts distinguish new rows, previously imported rows and rows with evidence from an earlier file. The client stops on conflict or an unverifiable response. Check that line, then repeat the exact file after resolving the discrepancy. A changed file always needs a new preview. Each row commits independently.

### Prepare your own input

Use a private UTF-8 file with the exact five-column header `reference,date,direction,amount,currency`. Separate fields with commas or use semicolons throughout. With semicolons, amounts can use a decimal comma. Enter ISO dates, `credit` or `debit`, positive amounts with exactly two decimal places and `EUR`. The format is deliberately narrow. Omit blank lines, quotes, thousands separators, totals, descriptions and extra columns. Enter each opaque ID once, without spaces, beginning with a letter or digit and using up to 96 ASCII letters, digits or `._:/-` characters. Up to 500 movements and 512 KiB per file.

If you convert a bank export, keep both files privately. The fingerprint identifies the exact CSV reviewed. Conversion cannot authenticate or establish completeness of the statement. The parser hashes the reference locally and sends only the alias, date, direction, amount, currency and digests.

## Review a match in the workspace

From **Open items → Bank statement entries**, open **Review matches** on a row. **Find a payment** shows existing receipts and payments in the right direction with money still available. A real supplier return can appear among inflows. You can filter by payment month and type. Follow the next page even when a filtered page is empty.

Select **Review document** and compare the payment reference, party, document number, dates and amount to the source. Enter part of the amount or choose the maximum available on both sides. Check both residuals and confirm. For example, an outgoing €40.50 entry matched for €10 to a €25 posting leaves €30.50 on the statement and €15 on the posting. The amount due on the invoice stays the same.

**Matching history** shows each decision and its evidence. Release a specific allocation in full before correcting it. You can exclude an entirely unmatched row with a reason and reopen it later. If a response is missing or the review changed, refresh and check the latest history before trying again. An accountant can read the history without changing it.

### Trace a payment to its source

In a document’s **Payment history**, expand **Statement matches**. Check matched and remaining amounts, releases and returns. **Verify statement entry** compares the payment event with the same version and digest in the movement history. Continue through older pages when requested. The source amounts describe the current movement. The amounts in an individual decision describe the instant it was saved.

A clerical reversal requires releasing active matches first. If money actually returned, record the return reason and match its opposite-direction entry separately. When permissions only cover payments, ask the person responsible for reconciliation to check the statement.

## Match cash already on the books

Matching explains a payment. It never posts another payment. All adjustments need `statements:write`, `collections:write`, `invoices:read` and `received_invoices:read` together. A key that only imports cannot decide matches.

1. Find the existing `pay_…` in `GET /v1/invoices/{id}/payments` or `GET /v1/purchases/{id}/payments`. Verify its date, reference, amount and source document. If no payment was booked, follow the [payment workflow](/docs/en/api/collections/) separately.
2. [Read the payment](/docs/en/api/operations/retrieve-payment-reconciliation/) with `GET /v1/payments/{id}/reconciliation`. Check `eligible`, `direction`, `remaining` and any reversal. Customer receipts require a credit. Supplier payments require a debit. An actual return uses the opposite direction.
3. [Read the movement](/docs/en/api/operations/list-statement-adjustments/) with `GET /v1/statement_movements/{id}/adjustments`. Check `movement` against the independently retained statement. Never infer a match from equal amounts alone.
4. [Save an allocation](/docs/en/api/operations/adjust-statement-movement/) with `POST /v1/statement_movements/{id}/adjustments`. Copy the movement version and its review digest, plus the separate payment review digest. Replace the illustrative fields below. The amount must fit both remaining balances.

```json
{
  "action": "allocate",
  "version": 0,
  "review_sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "payment": "pay_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
  "payment_review_sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "amount": "30.01"
}
```

A €54 credit can cover €30.01 of one payment and €23.99 of another. If the first payment totals €50.01, a second credit can cover its remaining €20.00. Read both headers again before each allocation. The API updates both matching histories in one transaction. An identical request repeated by the original caller returns 200 with the original adjustment, including after a later correction. A new adjustment returns 201. After a conflict refresh both sides and reassess the decision.

### Find payments without copying an ID

[List payment balances](/docs/en/api/operations/list-payment-reconciliations/) with `GET /v1/payment_reconciliations?period=2026-12&direction=credit`. Use the same four read permissions as for statements. By default `state=available` includes eligible payments with money left to match. Use `unmatched`, `partial`, `matched`, `cancelled` or `all` for a different view. Filter by `side=receivable` or `side=payable` and optionally by `document=inv_…` or `document=pur_…`.

The month follows the **payment date**. A bank booking may fall in another month. A returned supplier payment is a credit on the payable side. The two sides of a clerical correction appear under `cancelled`. Each page examines at most ten postings in descending payment ID order. Keep following `next_cursor` through empty pages. Select a payment, verify the original document via `GET /v1/open_items/{id}` and reread the matching history before confirming. The list never allocates cash automatically.

### Correct a match

Each action uses the same POST and a fresh `version` and `review_sha256` from the movement.

| Action | Additional fields | Effect |
| --- | --- | --- |
| `release` | Original `payment`, current `payment_review_sha256`, `releases` equal to the original allocation’s movement version, `reason` of `wrong_payment`, `duplicate` or `correction` | Releases that entire allocation once. Reallocate the correct amount separately. |
| `exclude` | `reason` of `outside_books`, `duplicate` or `bad_import` | Sets aside an entry with no matches. The full remaining amount and evidence stay visible. |
| `reopen` | `reason` of `review` | Returns an excluded movement to the unmatched list. |

For a clerical reversal, release all links to the mistaken payment first. A correction cancels both postings for matching. Use `returned` only for an actual return. The original payment retains its links and the return is its own cash item. Reversals still use the separate payments route.

### Verify both histories

Both reads return at most 20 adjustments at a time. Follow all cursors without changing filters. Begin again if the history changes. Each entry has a `record_sha256` over canonical JSON without that field. Follow `previous_sha256` by descending `version` on the movement and `payment_previous_sha256` by descending `payment_version` on the payment. These counters are independent of the invoice balance version. The first entry in either history has a null previous digest.
