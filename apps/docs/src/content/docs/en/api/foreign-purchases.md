---
title: Foreign purchases and self-invoices
description: Check the original, record one supplier purchase and review a separate TD17, TD18 or TD19 draft.
sidebar:
  order: 4.15
fiscal: true
last_reviewed: 2026-12-24
sources:
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10
  - https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=15G00143&atto.dataPubblicazioneGazzetta=2015-08-18&tipoDettaglio=vigente
  - https://def.finanze.it/DocTribFrontend/executePrintArticolo.do?articolo=Articolo+77&codiceOrdinamento=0000000000000770000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000&id=%7B404D429C-0000-C31B-ADB1-E44ECC2A8348%7D
---

Review an original supplier invoice before creating a document. Each request covers one positive EUR transaction. The original stays with the buyer. **This workflow never issues a fiscal number, files with SdI or books a payment.** Continue using the authorised filing process. A draft is excluded from sales and revenue.

## Open the register

Select **Foreign purchases** in the company workspace. The list shows the supplier amount, original reference and any proposed document type. Filter by transaction. If a filtered page is empty, check whether another page is available. A list refresh returns to the first page.

Open an entry to compare supplier, buyer, dates, lines and VAT. **Evidence and checks** shows the original file fingerprint, review digest, rules and linked draft. A missing or inconsistent draft blocks the detail. Check the original before retrying. An accountant can read this register. Employee access to ordinary supplier invoices alone does not grant access here. Production entries and test entries are separate.

## Record a purchase in the app

1. Choose **Record a purchase**. Use one supplier invoice for one positive EUR transaction. Confirm the type of purchase, supplier country, tax ID without a repeated EU prefix and supplier regime. Do not select the outside-territory case solely because the amount is small.
2. Enter the original number, issue and receipt dates and transaction date. Choose the original file, up to 32 MiB. The browser sends the file digest with the details you enter. Keep the original in your own records.
3. Enter each description, net amount in euros and applicable Italian rate. Review how the browser interpreted the decimal separator. A change to or from outside-territory treatment clears the rate choices.
4. Choose **Review purchase**. Compare parties, tax summaries, proposed date and original fingerprint. Check the existing reporting channels independently. If you edit anything, review the result and confirm both checks again.
5. The confirmation saves the immutable purchase and any linked draft. If a response goes missing, retry without changing the review or check the register first. A complete record here does not replace filing, accounting, preservation or VAT payment.

## Review a service

Start with a test company and synthetic data. Use a company key with `self_invoices:write` and `company:read`. Read access is included. For review alone use `self_invoices:read` and `company:read`. Owners, administrators and approvers have write access. Accountants can review. Assign employee scopes explicitly. Agent, legacy unrestricted and account-level keys cannot use these routes. A production review needs active direct billing for this company.

Send this body to `POST /v1/foreign_purchases/preview`. The sample digest covers the UTF-8 bytes of `Demo S-487` with a final LF. For your own purchase hash the original file locally, byte for byte, and keep it. Use the foreign tax ID without repeating an EU VAT prefix. Check VAT identification and VIES where applicable. The sample supplier code RF18 is an explicit choice. Verify the supplier regime, rates and taxable status with the accountant.

```json
{
  "purchase": {
    "origin": "foreign_supplier_invoice",
    "currency": "EUR",
    "kind": "services",
    "supplier": {
      "name": "Fornitore Esempio",
      "tax_id": "1234567AA",
      "tax_regime": "RF18",
      "address": {
        "country": "IE",
        "street": "Example Road",
        "street_number": "3",
        "city": "Dublin"
      }
    },
    "original": {
      "number": "S-487",
      "date": "2026-11-30",
      "received_on": "2026-12-03",
      "sha256": "607aae8228cdf2922ccc9d8f8fae0bef3de341aa9e84430704b6b3608888e405"
    },
    "operation_on": "2026-11-29",
    "lines": [
      { "description": "Software", "amount": "49.00", "vat_rate": "22.00" }
    ]
  }
}
```

For this Irish service, check TD17, the Italian buyer, receipt date 3 December and reporting target 15 January. VAT at 22% on €49.00 is €10.78. The example total of €59.78 does not increase the supplier amount. `example.sha256` covers a marked test XML checked by the isolated validator. `original.sha256` identifies the supplier file. `review_sha256` binds the purchase, buyer, company, mode, day, review and example.

## Record after an independent check

The example uses authenticated JSON helpers from your application. Review the first reply before making the second request. Only set both confirmations after checking classification, retained evidence and the other filing channels.

```js
const preview = await post("/v1/foreign_purchases/preview", input);
const saved = await post("/v1/foreign_purchases", {
  purchase: preview.purchase,
  review_sha256: preview.review_sha256,
  classification_checked: true,
  prior_filing_checked: true
});
if (saved.self_invoice) {
  const draft = await get("/v1/self_invoices/" + saved.self_invoice);
  console.log(draft.document_type, draft.supplier_amount, draft.tax);
}
```

The first write returns `201` and `Location`. On a lost response submit exactly the same body under the same identity. A successful replay returns `200` and the original IDs. A conflicting file, supplier reference or stale review returns `409 foreign_purchase_conflict`. Check the register before reviewing again. The reference check uses supplier country, tax ID, original year and number. A change of type cannot create a second draft for the same original.

- `GET /v1/foreign_purchases?kind=services` lists the sources, including entries without a draft. Open `GET /v1/foreign_purchases/{id}` to recheck the evidence digest.
- `GET /v1/self_invoices?document_type=TD17&date_from=2026-12-01&date_to=2026-12-31` lists drafts by document date. The date index can lag. Follow the saved ID directly for immediate reads.
- Follow `next_cursor` with the same filters even through an empty page. Keep company and mode unchanged.

## Rehearse a rejection in test mode

Open a test purchase with a draft. Under **Try an SdI outcome**, select a result and run the test. The history shows the latest attempt first. Open its SHA-256 or download the marked XML. The browser checks the exact file and compares it with the original preview, allowing only the sandbox number and transmission reference to change. Readers can download previous exercises. Production and purchases without a draft have no test panel.

Use a **synthetic** purchase with a linked draft in a test company. For the first attempt load the following JSON as `scenario`. The authenticated `bytes` helper must return the raw response as an ArrayBuffer. Every route in this exercise returns 404 in production.

```json
{
  "attempt": 1,
  "simulation_only": true,
  "outcome": "NS"
}
```

```js
const url = "/v1/test_helpers/self_invoices/" + saved.self_invoice + "/simulations";
const state = await get(url);
if (state.next_attempt !== scenario.attempt) throw new Error("Check history");
const command = { ...scenario, review_sha256: saved.review_sha256 };
const trial = await post(url, command);
const file = await bytes(url + "/" + trial.attempt + "/xml");
const sha = await crypto.subtle.digest("SHA-256", file);
const hex = Array.from(new Uint8Array(sha), n => n.toString(16).padStart(2, "0")).join("");
if (file.byteLength !== trial.xml.bytes || hex !== trial.xml.sha256) throw new Error("Check XML");
```

The simulation stores the marked XML and the chosen outcome together. The number `TEST-AF/1` belongs to the test company and document year. Never submit the file. The draft stays unnumbered. No receipt is requested from SdI. `NS` simulates rejection, `RC` delivery and `MC` non-delivery. These are independent exercises. They do not predict how SdI would process the document.

After a lost response, retry **the exact POST** with the same identity, attempt and outcome. The response is `200` instead of `201`. Changing an occupied attempt or using an outdated review produces `409 self_invoice_simulation_conflict`. To run a different exercise, review the history before choosing `next_attempt`. After 20 trials it is `null`. You can still retrieve past XML by attempt.

## Classify the transaction

| Input | Scope and dates |
| --- | --- |
| `services` | TD17. Ordinary EU services use receipt, supported non-EU services use the operation date |
| `intra_eu_goods` | TD18 for a confirmed intra-EU goods acquisition. Use receipt |
| `goods_in_italy` | TD19 for goods already in Italy bought from a non-established supplier. Use receipt for an EU supplier and the operation date for supported non-EU suppliers |
| `services_outside_italy` or `goods_outside_italy` | Only after confirming the purchase falls outside Italian VAT territorial scope. Use `0.00`. Up to and including €5,000 per transaction, the record has `outside_reporting` and no draft. Above that limit, review a TD17 or TD19 with N2.2 |

The territorial exclusion never applies just because the amount is small. Check [article 1(3-bis)](https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=15G00143&atto.dataPubblicazioneGazzetta=2015-08-18&tipoDettaglio=vigente) and [article 77(4) for the 2027 rule pack](https://def.finanze.it/DocTribFrontend/executePrintArticolo.do?articolo=Articolo+77&codiceOrdinamento=0000000000000770000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000&id=%7B404D429C-0000-C31B-ADB1-E44ECC2A8348%7D). The target is a planning date before any postponements. Confirm actual deadlines, VAT payment and F24 separately. See the [Agenzia guide, pages 11–16](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=11) and [operating specifications, section 3.2](https://agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10#page=108).

The assistant supports ordinary EU VAT territories and AE, AU, BR, CA, CH, CN, GB, HK, IL, IN, IS, JP, KR, MX, NO, NZ, SG, TR and US. Refer special territories, customs entries, non-EUR files, already reported invoices, corrections and unsupported cases to the accountant. Confirm RF19 treatment before choosing intra-EU goods. Domestic travel commissions issued by the customer require their own mandate and evidence. The XML indicator `CC` alone cannot determine a document type.
