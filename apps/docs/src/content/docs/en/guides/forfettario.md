---
title: Your first flat-rate invoice
description: Set up a forfettario business, check the RF19 calculation with INPS and stamp duty, and correct a simulated rejection.
sidebar:
  order: 3
fiscal: true
last_reviewed: 2026-12-18
sources:
  - https://www.fatturapa.gov.it/it/news/Fatturazione-elettronica-pubblicate-le-nuove-specifiche/
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Specifiche_tecniche_del_formato_FatturaPA_V1.5.pdf
  - https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture_2024.html
  - https://servizi2.inps.it/MessaggiZIP/Messaggio%20numero%207751%20del%2007-05-2012.pdf
  - https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf
  - https://www.gazzettaufficiale.it/eli/gu/2025/06/12/134/sg/pdf#page=24
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
---
Start with a **€1,000.00** fee and follow invoice no. 7 to simulated delivery. You can also try a rejection and correct the same invoice. Check that you see **Test** throughout.

:::caution[Before you start]
Use these example details only in the [local pilot](/docs/en/api/quickstart/). Start `npm run dev:pilot` and open `http://localhost:5173` without running either example script. A fresh server starts with no businesses. Keep real data out of the pilot. Never use these identifiers outside the exercise or submit its file. If you have an invitation, follow [sign-up and setup](/docs/en/guides/registrazione-e-configurazione/) and use approved test data. The public demo at `/demo` is a separate environment.
:::

## 1. Set up your test profile

If legal documents appear, read them and decide whether to proceed. Select **Flat-rate VAT number (forfettario)**. This example uses a self-employed professional in the INPS separate fund.

**From 11 January 2027**, keep **RF19** for this profile. OpenFatture selects the XML schema automatically. The new **RF21** code is for eligible third-sector organisations. See [what changes for existing XML](/docs/en/api/sdicoop/).

| Field | Local example |
| --- | --- |
| Italian VAT number and tax code | `24729231993` and `XXXMRA80A01H501D` |
| First and last name | Mario Xx |
| Tax address | Via di Prova, 00100 Roma, RM |
| Activity and email | Professional, `pilot@example.invalid` |
| Pension scheme | INPS separate fund (Gestione separata), with the 4% surcharge |
| Stamp duty | Charge the customer |
| Next invoice number | `7` |
| Optional IBAN | `IT11V9752326785511655992497` |

Review the summary, especially identity and numbering. Choose **Create my business**, then **Create the first invoice**. Already on **Home**? Check the selected business and open **Invoices** to create an invoice.

## 2. Add an Italian customer

Choose **New customer** and the Italian business or professional option. Fill in the form manually. In environments connected to VIES, pasting a VAT number into search may trigger an external lookup.

- Enter **Cliente di prova SRL**, VAT number `73251871999`.
- Enter **Via Esempio**, postal code `20100`, city **Milano**, province `MI`.
- Select delivery by recipient code, enter `RC00000` and choose **Save the customer**.

Check the name above the lines. Next time, search using the first few letters of the name. For other cases, such as a PEC certified mailbox or a private individual with a tax code, choose the relevant customer type and channel. The recipient code identifies a delivery channel. Simulated delivery does not verify that it exists. See the [Italian Revenue Agency’s routing guide](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html).

## 3. Calculate and save

Enter **Consulting example**, quantity `1`, unit price `1,000.00`. Enter just the fee. Check the date, payment method, any due date and IBAN. On a small screen choose **Go to the preview**.

| Item in this example | Amount |
| --- | ---: |
| Fee with Natura code `N2.2` | €1,000.00 |
| Surcharge on the fee alone | €40.00 |
| Stamp duty charged to the customer | €2.00 |
| VAT and withholding | €0.00 |
| **Amount payable** | **€1,042.00** |

If you agreed on a total, select a customer and enter a single line description, then choose **Calculate from total**. Try `1,042.00`, choose **Calculate price** and review the breakdown. At quantity `1`, the proposed unit price is `1,000.00`. **Use this price** updates only the line. Try `78.00` to see how charging stamp duty creates a gap in the possible totals. The app leaves the price unchanged when there is no exact match.

Read the warnings to understand the assumptions. If the total differs, check your profile and look for duplicate lines you may have entered for the surcharge or stamp duty. Choose **Check the file**, wait for the result, then **Save the draft**. Reload to verify the lines and total. The original draft has no number. A technical check cannot establish tax compliance or guarantee acceptance by Italy’s exchange system (SdI).

## 4. Simulate delivery or fix a rejection

Choose **Finalize…** and recheck the recipient and total. Finalizing assigns the number. **Finalize without sending** lets you stop before simulation. To test sending, pick one of these outcomes.

- **Delivered**. Select delivery and **Finalize and send the test**. Wait for the timeline to show delivery. Queuing is only the first step.
- **Rejected**. Simulate rejection, read the notification, choose **Correct and resend** and change the example line. Recheck the file and total, select delivery, then **Finalize and send the test again**. You should see the same number 7 and two attempts in the timeline.

In **Invoices**, select **PDF** on the row or open the invoice and choose **Download PDF**. You can get a courtesy copy while waiting for the outcome. Save a draft and choose **Download pro forma** for an unnumbered copy. Every page of a test document is marked.

Choose **Download the XML file** on the finalized invoice. Look for `DOCUMENTO DI PROVA`, `<Numero>7</Numero>` and `<ImportoTotaleDocumento>1042.00</ImportoTotaleDocumento>`. **Print summary** gives you a courtesy view of the test. See the [invoice lifecycle](/docs/en/guides/invoice-lifecycle/) for when you can delete a draft or release a number.

Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.

## 5. Prepare the next invoice

- **Profile** → **Edit profile** lets authorized users change stamp duty, surcharge or a simple IBAN, for example. Save and review open drafts. Finalized invoices keep their original data.
- **Save to catalogue** stores the description and unit price. **Insert** copies those values to a new line. Check the quantity. Later catalogue changes leave previous invoices alone.
- **Use as template** starts with the customer and lines. Check the date, payment and notes again. The new document has its own numbering and attempt history.
- On **Home**, compare the annual total with the list filtered by date and status. It includes numbered documents even after rejection. A reopened draft drops out until finalized again. A partial summary may miss documents. Keep separate records for receipts and tax estimates.

## Try a different calculation

Change one profile setting at a time and create a fresh preview. These are expected results for a domestic test service with the settings shown.

| Fee | Surcharge | Stamp duty | Customer total |
| ---: | --- | --- | ---: |
| €60.00 | 4% | None | €62.40 |
| €75.00 | 4% | Charged | €80.00 |
| €77.47 | Off | None | €77.47 |
| €77.48 | Off | Charged | €79.48 |
| €1,000.00 | 4% | Absorbed | €1,040.00 |
| €1,000.00 | Off | Absorbed | €1,000.00 |
| €1,500.00 | 4% | Charged | €1,562.00 |
| €1,500.00 | Off | Charged | €1,502.00 |

For €75, the surcharge brings the amount the software checks to €78. When you absorb stamp duty, the software still flags it in the file where applicable and leaves the customer total unchanged. The setup differs for a craft or trading business. For a professional pension fund, select the fund and any applicable contribution rate.

:::note[Scope and sources]
These are software settings. Confirm your regime, calculation base, stamp duty treatment and invoice wording with an accountant. See [INPS message 7751 on the surcharge](https://servizi2.inps.it/MessaggiZIP/Messaggio%20numero%207751%20del%2007-05-2012.pdf), the [Revenue Agency’s stamp duty guide](https://www1.agenziaentrate.gov.it/web_app_entrate/bollo_fatture_2024.html) and its [guide to completing e-invoices](https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V_1.9_2024-03-05.pdf). The source documents are in Italian.
:::

If the preview identifies a healthcare service to a private individual as `paper_health`, the software blocks XML, finalization and sending. Keep the correct customer type. The alternative healthcare process is outside this pilot. See [Article 2 of Legislative Decree 81/2025](https://www.gazzettaufficiale.it/eli/gu/2025/06/12/134/sg/pdf#page=24). Some cross-border cases also require another workflow, including a flat-rate trader invoicing an EU business. If you see `derivation.feature_pending`, check the [error details](/docs/en/api/errors/) and stop the exercise for that case.
