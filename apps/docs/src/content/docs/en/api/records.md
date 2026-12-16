---
title: Profiles, customers and products
description: Create a sandbox, guard against lost profile edits and reuse customer and product data.
sidebar:
  order: 3
---
Before changing records, check the [session headers](/docs/en/api/requests/). Use the examples in the local pilot. The JSON bodies below are examples to submit once in the chosen sandbox.

## Create a business for testing

Send [POST /v1/companies](/docs/en/api/operations/create-company/) with a fresh `Idempotency-Key` for each intended business. This body creates a test-only sandbox.

```json
{"sandbox_only":true,"preset":"forfettario_professional","display_name":"Studio API"}
```

Other presets include `forfettario_trader`, `srl` and `rf01_professional`. The RF19 app editor targets the flat-rate regime. The `201` response contains the `cmp_…` ID to send in `OpenFatture-Company`. Also set `OpenFatture-Mode: test`. A sandbox has no live profile.

To reproduce the app setup locally use the body with `profile` and `next_invoice_number` from the [Node.js example](/docs/examples/forfettario.mjs). This path creates the company, a first account if needed, the `FV` series, an inactive operational profile and its test copy. Using `test` on subsequent calls does not turn this company into a test-only sandbox.

## Change a profile setting

1. Read [GET /v1/company/profile?mode=test](/docs/en/api/operations/retrieve-fiscal-profile/). Check `livemode: false` and keep the `ETag`, including the quotes.
2. In [PATCH](/docs/en/api/operations/update-fiscal-profile/) send only changed members of `profile`, without wrapping them in another `profile`. Replace the ID and `"3"` in this example with the values you read.
3. Check the response and new `ETag`. On `412` read the record again. Another person may have updated the same field.

```http
PATCH /v1/company/profile?mode=test HTTP/1.1
Authorization: Bearer demo
OpenFatture-Company: cmp_…
OpenFatture-Mode: test
OpenFatture-Version: 2026-12-01
If-Match: "3"
Content-Type: application/merge-patch+json

{"forfettario":{"stamp_duty_policy":"absorb"}}
```

JSON Merge Patch applies. An omitted member stays unchanged, `null` removes a member and an array replaces **the entire array**. Preserve all accounts and metadata before editing `bank_accounts`. The result must be a valid profile. Recheck drafts showing `derivation_stale: true`. Finalized documents retain their original snapshots.

To match the next invoice example, restore the stamp recharge in a second update. Use the new `ETag` and the same path.

```json
{"forfettario":{"stamp_duty_policy":"charge_customer"}}
```

[Company settings](/docs/en/api/operations/update-current-company/) are separate from the fiscal profile. In test mode you can edit those settings only on a test-only sandbox. [reset_from_live](/docs/en/api/operations/reset-test-profile-from-live/) replaces the test profile with the operational one and requires live credentials. Leave it out of this exercise.

## Choose a customer type

Every customer needs an `address`. These are the additional minimum keys for each `type`. Open the variants of [POST /v1/customers](/docs/en/api/operations/create-customer/) for address constraints and optional fields.

| Type | Identification |
| --- | --- |
| `it_business` | `name`, `vat_number` |
| `it_entity` | `name`, `tax_code` |
| `it_individual` | `first_name`, `last_name`, `tax_code` |
| `foreign_business` | `name`, `country`, `tax_id` |
| `foreign_individual` | `first_name`, `last_name`, `country` |
| `public_administration` | `name`, `tax_code`, `office_code` |

```json
{
  "type": "it_business",
  "name": "Cliente di prova SRL",
  "vat_number": "73251871999",
  "address": {
    "street": "Via Esempio",
    "postal_code": "20100",
    "city": "Milano",
    "province": "MI"
  },
  "delivery": { "recipient_code": "RC00000" },
  "client_reference_id": "crm-1"
}
```

For an Italian business, choose a single `delivery` channel. Use a seven-character `recipient_code`, a `pec` address or `{"none":true}` for no channel. When switching from a code to PEC, remove the old member in the same [customer PATCH](/docs/en/api/operations/update-customer/) with `{"delivery":{"recipient_code":null,"pec":"prova@example.invalid"}}`. The simulator sends no courtesy emails.

- Store the returned `cus_…` ID. A repeated VAT number may trigger a `duplicate_vat` warning. A `client_reference_id` already in use for a customer in this company and mode blocks creation with `409`.
- [Search by prefix](/docs/en/api/operations/list-customers/) with `?q=cliente`. For a person, start with the surname. To recover a creation use `?client_reference_id=crm-1` alone, without `q` or `cursor`.
- [VAT lookup](/docs/en/api/operations/lookup-vat-number/) returns `result` as `valid`, `not_found` or `unavailable`. VIES is offline in the local pilot. In a connected environment the lookup may send the number to an external service. Verify details independently if there is no match.
- [Deleting a customer](/docs/en/api/operations/delete-customer/) releases its external reference. Invoices keep their own snapshots. Check draft references before deletion.

## Reuse a product

Use [POST /v1/products](/docs/en/api/operations/create-product/) to store a product with a decimal price. Omit `vat` to defer to the invoice profile.

```json
{"name":"Consulenza","unit_price":"60.00","unit":"ora"}
```

Read an item from the [catalogue](/docs/en/api/operations/list-products/) and copy `name` to `lines[].description`, along with `unit_price` and any relevant line details. Set quantity on the invoice. A product ID cannot stand in for the line description. [Editing](/docs/en/api/operations/update-product/) or [deleting](/docs/en/api/operations/delete-product/) the product leaves copied prices alone. Continue with [preview, XML and sending](/docs/en/api/invoices/).
