---
title: Delivery notes and dispatch
description: Prepare and issue a numbered DDT for a domestic goods sale, confirm departure and track remaining quantities.
sidebar:
  order: 4.13
---

A delivery note (DDT) records a shipment. It has a separate annual sequence and creates no invoice, receivable or SdI transmission. Review the [Torino Chamber of Commerce guidance](https://www.to.camcom.it/321-il-documento-di-trasporto-ddt) on identifying the parties and goods, timing, numbering and giving the recipient a copy. Check applicability with your accountant. The business remains responsible for the original, delivery and retention.

## Set up the warehouse

Use one company and one mode. Start with a synthetic [S.r.l. in test](/docs/en/api/first-sale/) and a saved Italian business customer. Supported here are ordinary domestic sales by RF01 S.r.l. or S.r.l.s. with immediate VAT at 4%, 5%, 10% or 22%. Keep returns, consignment, exempt and cross-border goods on the existing process.

| Work | Required company scopes |
| --- | --- |
| [List](/docs/en/api/operations/list-delivery-notes/) or [inspect](/docs/en/api/operations/retrieve-delivery-note/) prices, parties, shipping and quantities | `delivery_notes:read`. Either other delivery grant includes this read. |
| Prepare or revise an unissued draft | `delivery_notes:write` and `customers:read` |
| Discard an unissued draft | `delivery_notes:write` |
| Assign a DDT number | `delivery_notes:issue` and `customers:read` |
| Report dispatch or non-use | `delivery_notes:issue` |

Owners, admins and billing managers have operational access. Accountants can read. Employees need explicit scopes. Issue and preparation are independent. Company keys must name the scopes. Agents, legacy unrestricted keys, viewers and account keys cannot use this register. Delivery-note permissions alone grant no invoice permissions.

## Use the warehouse register

Open **Delivery notes** for the selected company. Filter by state or month, or enter an exact order reference or DDT number and press **Apply filter**. **Available to invoice** shows dispatches with unallocated goods. Continue to the next page even if the current one is empty.

1. Open a draft. Check seller, buyer, shipping address, carrier, date and goods. The next number is a proposal. Another person may take it first.
2. Select **Issue delivery note**. Check the dedicated sequence and confirm departure has not happened. Recheck the proposed number. If another clerk took it, refresh the DDT and start the review again.
3. Print the issued DDT. **Record dispatch** only after physical handover. **Cancel unused DDT** is for a numbered document that was never used. Choose the supporting file and confirm the facts. The browser sends the file digest. Keep the original in your own records.
4. After dispatch, see the allocated and remaining units on each line. Quantities on invoice drafts count as allocated. Expand **Record and fingerprints** to compare the shipment, revision and proof digests.

A shipping clerk with only `delivery_notes:issue` can record dispatch for a numbered DDT. Reading saved customers is also required to assign numbers. No invoice or directory access is implied by a DDT grant.

## Prepare a draft in the browser

Choose **New delivery note**. Use an opaque order code and select a saved Italian business. The buyer’s address is filled in for delivery. Replace it for a warehouse, branch or other destination. Selecting another buyer replaces this address.

Enter packages and packaging. For a third-party carrier also add the business name, VAT number and address. The optional departure time uses the delivery date in Rome. Avoid a skipped or repeated local time when clocks change. Add up to 50 goods lines with units, prices before VAT and explicit rates. Choose **Save DDT draft**.

Check the saved details before issuing. **Edit DDT draft** replaces the unnumbered shipment and keeps its order reference. If you lose the save response, look up the original reference before trying a new one. On a changed customer, select the buyer again. After another clerk edits or issues a draft, reload the latest version and review it.

## Prepare and check

[POST /v1/delivery_notes](/docs/en/api/operations/register-delivery-note/) reserves a unique `reference` for the company and mode. Use an opaque order code. Replace `cus_…` and the sample date. Use today in Rome or a future planned date.

```json
{
  "reference": "ORDER-2026/01",
  "details": {
    "date": "2026-12-07",
    "customer": "cus_…",
    "lines": [
      {
        "description": "Quaderno A4",
        "quantity": "10",
        "unit": "PZ",
        "unit_price": "1.50",
        "vat_rate": "22.00"
      }
    ],
    "shipping": {
      "cause": "sale",
      "transport_by": "seller",
      "packages": 1,
      "appearance": "Cartone",
      "destination": {
        "street": "Via degli Esempi",
        "street_number": "3",
        "postal_code": "20100",
        "city": "Milano",
        "province": "MI"
      }
    }
  }
}
```

- Each of 1–50 goods lines needs description, positive quantity, unit, positive net unit price and explicit VAT. An optional `item_code` identifies the goods.
- Choose `seller`, `buyer` or `carrier`. Only `carrier` needs and accepts a `carrier` object with `name`, `vat_number` and Italian `address`. Check destination, appearance and package count. Optional fields include `freight` (`prepaid` or `collect`), `weight_kg` and `starts_at` with UTC offset on that Rome day.
- To [revise](/docs/en/api/operations/revise-delivery-note/), submit `version`, `state_sha256` and all `details`. To [discard](/docs/en/api/operations/cancel-delivery-draft/) a draft, send the same two checks and `discard_unissued: true`. Cancelled records remain in the register. A changed fiscal profile or saved customer needs a new review.

## Issue before departure

On the scheduled day, refresh the draft. Check that the business reserves the annual `OF-DDT-YYYY-000001` sequence exclusively for OpenFatture and has no competing writer. Live issue requires a current active direct company. Check goods, dates and addresses and [confirm the number](/docs/en/api/operations/issue-delivery-note/) using the values you read. Confirm only facts you have verified.

```json
{
  "version": 1,
  "state_sha256": "<state_sha256>",
  "expected_number": "OF-DDT-2026-000001",
  "reviewed": true,
  "before_departure": true,
  "dedicated_series_checked": true
}
```

The number is final. No PDF, customer message or carrier booking runs automatically. Give the recipient the appropriate documentation. Once handed over, [record dispatch](/docs/en/api/operations/record-delivery-dispatch/) using the latest `version` and `state_sha256`, `action: "dispatched"`, `evidence_checked: true` and `evidence_sha256` of the evidence you retain. A scheduled start must have passed. If an issued document was never used, report `cancel_unused` instead, with evidence. A reported dispatch is final. The service records your declaration and does not authenticate a signature.

## Print a DDT for the carrier

[GET /v1/delivery_notes/{id}/pdf](/docs/en/api/operations/retrieve-delivery-note-pdf/) requires `delivery_notes:read`. Read the DDT, check its state and request that revision, for example `?version=2&redirect=false`. On `412`, refresh and check the new version before printing. The company details, buyer, delivery address, carrier, quantities and terms digest come from the saved shipment. The printout omits prices, invoice amounts, contact channels and reconciliation evidence. Test documents, drafts and cancelled DDTs carry a warning on every page.

With hosted storage, fetch the five-minute URL without forwarding credentials and compare the file SHA-256 with `sha256`. The terms fingerprint printed in the footer identifies the saved terms independently of language and layout. A local installation can stream the PDF directly. A download never records dispatch. A previously printed or downloaded file cannot update itself. Verify the current version and status before handover. Replace superseded copies and never share the original download link.

## Recover and reconcile

- Repeat the exact request with the same actor after a lost response. You receive the current record even if it has advanced. A conflicting request returns `409 delivery_note_conflict`. Re-read before any new action.
- Use `GET /v1/delivery_notes?available=true&month=2026-12` and follow the cursor through empty pages. Availability starts at reported dispatch. Compare each line’s `quantity`, `committed` and `remaining`. A committed unit can still be on a draft.
- The [deferred sale example](/docs/en/guides/srl/) shows how numbers and line assignments appear in XML.

## Prepare a deferred draft from the register

Open a dispatched note with quantities available. In **Prepare deferred invoice**, enter a unique billing reference. The list offers other dispatches to the same saved buyer during the same month. Use **Add DDT**, choose the lines and specify how much to invoice now. Each included DDT needs at least one selected line. Check the remaining units before continuing.

Choose **Preview TD24**. Review the date, mapping from DDT lines to invoice lines, buyer, VAT and gross total. The preview does not reserve anything. Changing the selection requires a new review. Confirm the document check and choose **Create TD24 draft**. This reserves goods and creates one unnumbered draft. Add any payment instructions and review the sale before issuance.

A clerk needs `delivery_notes:write`, `invoices:write` and `customers:read`. With read access to both delivery notes and invoices, **Linked invoices** shows which drafts or invoices have claimed quantities. It also shows released reservations. Follow the invoice for its actual fiscal status. After an interrupted confirmation, inspect this list or retry the same selection and reference. Do not start a second request with a different reference until you know the first result.

## Review the resulting invoice

Open the draft from either DDT. The invoice shows the DDT numbers, dates and assigned line numbers. **Check linked dispatches** reads and checks the original reservation before opening the warehouse links. It requires both `invoices:read` and `delivery_notes:read`. An invoice-only reviewer sees the references on the document without making warehouse requests.

Draft editors with customer read access can review the linked buyer, change payment terms, select the register before numbering and add notes. For a routing correction, edit the saved customer first, then reopen the draft and check the new preview. The editor keeps the delivery date and goods fixed. A separate issuer with no edit rights can review the stored draft. Production numbering and sending each require their own permission and confirmation, including the register number, date, total and document fingerprint. This browser flow covers ordinary RF01 goods drafts created from this register. A generic TD24 cannot use this production shortcut.

In test mode, deleting an unnumbered draft or voiding an eligible invoice shows the release of the reserved goods. For either action check the DDT history and available quantities afterward. The browser does not offer these actions in production.

## Combine two deliveries in one TD24

1. Dispatch the first example. Prepare a second with a different order reference, the same customer, goods, quantity and month, and the next DDT number. Report the second dispatch. Read the current ID, version and `state_sha256` of each note. Use a new consolidation reference.
2. [Preview](/docs/en/api/operations/preview-delivery-billing/) with `delivery_notes:read`, `invoices:read` and `customers:read`. Replace the sample IDs, versions and digests. The selection uses 4 of the first 10 units and all 10 from the second shipment.

```json
{
  "reference": "DEC-001",
  "notes": [
    {
      "id": "<first_id>",
      "version": 3,
      "state_sha256": "<first_state_sha256>",
      "lines": [{ "line": 1, "quantity": "4" }]
    },
    {
      "id": "<second_id>",
      "version": 3,
      "state_sha256": "<second_state_sha256>",
      "lines": [{ "line": 1, "quantity": "10" }]
    }
  ]
}
```

3. Check both DDT numbers, the saved buyer, the latest shipping date, the line links under `document.references.delivery_notes`, €21.00 net, €4.62 VAT and €25.62 gross. Check the remaining quantities, 6 and 0. No quantities are reserved at preview. You can include `series` and `payment` before preview.
4. [Commit](/docs/en/api/operations/create-delivery-billing/) with `delivery_notes:write`, `invoices:write` and `customers:read`. Resend the exact selection plus `review_sha256` from the preview, `expected_total` set to its `document_total` and `documents_checked: true`. The response has the single draft ID under `invoice`. The invoice links back via `origin_deliveries.id`. No fiscal number is assigned. Review issuance separately.
5. [Read the reservation](/docs/en/api/operations/retrieve-delivery-billing/) or [list every use of a DDT](/docs/en/api/operations/list-delivery-billings/) with `delivery_notes:read` and `invoices:read`. Check the linked invoice for delivery and fiscal status. Each allocation records the quantity immediately after reservation. Read the DDT itself for today’s balance.

### Limits and corrections

- Up to 20 distinct DDTs and 200 rows per request. Use the original DDT line number in ascending order on each note. All shipments must be in the same month and for the same seller and saved buyer. The draft uses the last delivery date. Check the [TD24 guidance](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=26) for timing and applicability.
- For a partial line choose a quantity with an exact cent value before VAT. The remainder must still have a positive value. This avoids charging an extra cent by splitting a line. Full residual quantities use the normal rounding rules.
- A lost commit reply is safe to repeat as the same actor with the same body. A stale selection needs a new review. A competing writer cannot take the same units. If a buyer’s details change, review the updated draft before numbering.
- The source, buyer identity, goods, date, DDT references and amounts stay fixed. A reviewed routing correction or new payment terms can be recorded on the draft. Reopening, an SdI rejection or a retry keeps the original allocation. A valid deletion of an unnumbered draft or void of an eligible invoice releases only its own quantities. Both actions require `delivery_notes:write` in addition to the ordinary invoice permission. The old reference remains taken.
