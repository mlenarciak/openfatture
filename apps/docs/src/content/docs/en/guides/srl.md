---
title: Invoice as an Italian S.r.l.
description: Try a two-rate advance, a travel sale and an exempt premium. Verify totals and numbering before changing providers.
sidebar:
  order: 4
fiscal: true
last_reviewed: 2026-12-20
sources:
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture.html
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/KnowledgeBases2/FattElettr_UIKIT/attach/DatiFatture/CIRCOLARE_N_1_DEL_7_FEBBRAIO_2017.pdf
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
---
A booking may produce two documents, for example a travel package and a separate insurance premium. In this exercise each document gets its own external reference and total to verify. Use synthetic data and **Test** mode throughout.

## Set up the company

With a session or an account test key, send this body to [POST /v1/companies](/docs/en/api/records/). Keep the returned ID. For subsequent calls set `OpenFatture-Company` to that ID and `OpenFatture-Mode: test`.

```json
{"sandbox_only":true,"preset":"srl"}
```

The preset creates a fictional RF01 company. For a real S.r.l., check the registered name, VAT number, tax code, registered office, REA details, share capital, shareholder status, liquidation status, PEC and payment details. Identify the legal supplier independently of the transmission channel owner.

RF01 is sufficient for ordinary sales. To try the two additional examples, read the profile and send this change to [PATCH /v1/company/profile?mode=test](/docs/en/api/operations/update-fiscal-profile/) with the latest `ETag` in `If-Match`. The array replaces the previous selection.

```json
{"ordinario":{"additional_tax_regimes":["RF11","RF18"]}}
```

This option is available for S.r.l. and S.r.l.s. companies with a business activity. Set `operation_regime` only on the documents that use it. The response field `tax_regime` gives the effective regime on the document. Check `RegimeFiscale` in the XML. Neither the series nor the buyer’s country determines the regime.

## Verify three amounts

[Create a test customer](/docs/en/api/records/) and replace `cus_…`. For each example submit the same body first to `POST /v1/invoices/preview`, then to [POST /v1/invoices](/docs/en/api/invoices/). A preview consumes no number. If `expected_total` differs from the calculation, inspect the error breakdown before correcting the draft.

### Ordinary advance

€100.00 at 10% and €50.00 at 22% produce two VAT summaries, €21.00 in VAT and a **€171.00** total. Use TD02 only for a confirmed ordinary advance.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-1",
  "document_type": "TD02",
  "lines": [
    {"description":"Acconto A","unit_price":"100.00","vat":{"rate":"10.00"}},
    {"description":"Acconto B","unit_price":"50.00","vat":{"rate":"22.00"}}
  ],
  "expected_total": "171.00"
}
```

### Travel package

This example assumes the accountant has confirmed margin treatment and the legal reference. The N5 line totals **€600.50** with no VAT shown separately. Margin settlement remains an accounting task.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-2",
  "operation_regime": "RF11",
  "lines": [
    {"description":"Pacchetto di prova","unit_price":"600.50","vat":{"rate":"0.00","nature":"N5","legal_reference":"Art. 74-ter DPR 633/1972"}}
  ],
  "expected_total": "600.50"
}
```

The RF11 workflow accepts N5 with optional N2.2 adjustments or N3.6 with optional N1 lines. Each line needs a legal reference. With N2.2 or N3.6 set `overrides.stamp_duty.applies` explicitly. When duty applies, specify whether to pass it to the customer with `charge_customer`. Exclude existing stamp charges that the calculation will create again. Exclusion of RF11 from the automatic list B checks does not determine the treatment on its own.

### Exempt premium

RF18 means “Other”. This workflow requires N4. Use NB1 only when insurance tax absorbs stamp duty on the insurance document, as described in the [Revenue Agency guide](https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture.html). The total here stays **€120.00**.

```json
{
  "customer": "cus_…",
  "client_reference_id": "test-invoice-3",
  "operation_regime": "RF18",
  "lines": [
    {"description":"Premio di prova","unit_price":"120.00","vat":{"rate":"0.00","nature":"N4","legal_reference":"Art. 10 c. 1 n. 2 DPR 633/1972"}}
  ],
  "altri_dati_gestionali": [{"type":"NB1"}],
  "expected_total": "120.00"
}
```

## Check a deferred delivery before billing

For goods supplied to one buyer in one month, first confirm the transaction and the invoice date with your accountant. See the [Agenzia guide for TD24](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=26). For a three-line TD24 dated 7 December 2026 replace `cus_…` with your test customer and use this request in the [preview](/docs/en/api/operations/preview-invoice/).

```json
{
  "customer": "cus_…",
  "document_type": "TD24",
  "date": "2026-12-07",
  "lines": [
    { "description": "Quaderno", "quantity": "10", "unit_price": "1.50", "vat": { "rate": "22.00" } },
    { "description": "Penna", "quantity": "10", "unit_price": "0.50", "vat": { "rate": "22.00" } },
    { "description": "Album", "quantity": "10", "unit_price": "2.00", "vat": { "rate": "22.00" } }
  ],
  "references": {
    "delivery_notes": [
      { "number": "A/101", "date": "2026-12-01", "lines": [1, 2] },
      { "number": "A/102", "date": "2026-12-07", "lines": [3] }
    ]
  }
}
```

Give every invoice line exactly once. Use ascending one-based line numbers for each DDT. This check supports up to 20 distinct delivery notes dated in the same month, no later than the invoice, without automatically added lines. A single DDT that covers the whole invoice still needs the complete list in JSON. The XML omits that redundant list as specified by [FatturaPA, section 2.1.8](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=4).

The preview and XML checks consume no quantities. Supplying this block directly to create or patch a draft returns `422`. The free-form `fatturapa_overrides.DatiDDT` path remains disabled. A documented service without a DDT is a separate case.

## Before switching

1. Have the accountant confirm the classification, dates, stamp treatment and [document codes](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf#page=6). The software supports a limited set of combinations. Hold unsupported cases separately, including self-billing with reversed roles.
2. Reconcile the register, submissions, receipts and archive. Confirm the first free number of each [annual series](/docs/en/api/invoices/). Disable manual sends on the old channel for new documents too. Continue checking prior submissions there.
3. Rehearse in **Test**. For operational use verify the [mandate, activation and SdI receipts](/docs/en/api/sdicoop/). Register the incoming address only after verifying reception. Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.

## Issue as the activated company

An owner of an S.r.l. or S.r.l.s. with an active, verified direct mandate can open the company in the hosted workspace. The personal RF19 upload flow cannot activate a company. The operator must first check the business and the authority to issue and receive. The app checks the company, live profile and binding evidence on entry. The supplier receipt address has a separate [registration check](/docs/en/api/sdicoop/).

1. Confirm the VAT number under **SdI sending enabled**. In **Fiscal profile**, review the REA details, bank account, activities, year, dates and next number for each series. For an existing register, use the [handover review](/docs/en/api/invoices/) after the previous writer stops. Opening another series is permanent. A test register has no effect on a live register.
2. Start a genuine draft. Select TD01 or, for an ordinary advance, TD02. Review the customer's route, VAT, stamp treatment, series and total. RF11 and RF18 are available only when enabled in the live profile. The editor cannot release a TD24 or send to a public administration.
3. **Finalize…** shows the precise number for review. **Assign number** checks the profile, current version, document, date, total and expected number. If another user has taken it, close the dialog and check the new number. **Review and send…** is a separate decision about the frozen document. If an answer is lost, check its attempts in **Invoices** before taking any other action.
4. To adjust a confirmed sale, open it and choose **Adjust this invoice** for a linked TD04 or TD05 draft. For an earlier sale, use [History](/docs/en/api/history/) to reconcile the original first. Confirm the reference, amounts and reason for each correction.

### Split the work

After activation, [invite the team](/docs/en/guides/team-e-studio/) and give each person the minimum access for their task. A colleague selects **Open production workspace** for your business and sees the permitted sections. Review the saved draft, issuer, number and amount before finalizing. Reopen the numbered sale and check the destination before sending. Keep the two actions separate when different people approve and dispatch.

## Check live records after cutover

When you have access to the monitor, select the company on Home, choose **Check live SdI records** and confirm the company ID. Sandbox companies have no monitor. The workspace stays in Test. A live read starts only when you request it.

- In **Outgoing invoices** enter the exact `client_reference_id` assigned by your billing system and choose **Check live status**. Use an opaque reference without personal data or secrets. Check the document number, total, status and fiscal issuance separately. If a record is missing, pending or marked for review, reconcile it with your billing system before considering another submission. Approvals remain in the originating system.
- In **Supplier files** choose **Load received files** to list up to ten verified files at a time, newest first. Match each SdI identifier and receipt time (Rome) against your register. One file may contain several invoices. Use **Next** or **Previous** to change pages.

The monitor only reads summaries. It offers no approval, send, retry or XML download. Repeat a lookup for an updated result. Closing the window or switching views clears the result. See [team permissions](/docs/en/guides/team-e-studio/) to grant each view independently.
