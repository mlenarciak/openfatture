---
title: 'Sign-up and first setup'
description: "How to sign up with the invite code, confirm your email, and what the setup of a flat-rate (forfettario) VAT number asks."
fiscal: true
last_reviewed: 2026-12-07
sources:
  - https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190
  - https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1
  - https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;642
  - https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21
  - https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art2
---
During the pilot, sign-up is by invitation only. You need the **invite code** from your invitation email, an email address and a password of at least 12 characters.

## 1. Create the account

Open **Create your account** from the sign-in page (address `/signup`) and enter:

- the invite code, copied in full;
- the email you will sign in with;
- a password of at least 12 characters: a long phrase is fine, no symbols required.

Before the account is created you accept the terms of service (with the data processing agreement) and confirm you have read the privacy notice. The clauses in section 15 of the terms are approved with a second checkbox, as articles 1341 and 1342 of the Italian Civil Code require.

If the code is invalid, expired or already used, the page says so and keeps what you typed.

## 2. Confirm your email

We send you a 6-digit code. Enter it on the **Check your email** page. If it does not arrive, look in your spam folder or ask for a new one: the latest one counts. Then choose **Sign in and continue** and sign in with your email and password.

## 3. Updated legal texts

If we have published a new version of the terms or the privacy notice since you signed up, we show it at your first sign-in and ask you to accept it. You can also sign out without accepting.

## 4. Who issues the invoices?

Choose the situation that describes you. **Flat-rate VAT number (forfettario)** is available today; sole traders and professionals in the standard regime, and companies, follow soon. If you are in another regime (for example the *minimi*), do not have a VAT number yet, or are an accountant, the page tells you what to do.

## 5. Flat-rate VAT number: two screens

**Tax identity.** VAT number, tax code, first and last name, tax address (street, street number, postcode, municipality, province), whether you are a professional or run a business, and the business email (proposed: the one you sign in with). VAT number and tax code are checked as soon as you leave the field.

**How you invoice.** Where you pay your pension contributions (INPS *Gestione separata*, a professional fund, the INPS scheme for craftspeople and traders, or "I don't know"), whether you add the 4% INPS surcharge, who pays the stamp duty, the number of your next invoice and, optionally, your IBAN. With a professional fund you say which one and, optionally, the supplementary contribution (*contributo integrativo*) to charge; with a healthcare fund we also ask whether you provide healthcare services.

Every choice has a **Why?** that explains what it changes on the invoice. Your answers stay in this browser tab until the business is created, so a reload does not lose them.

## 6. Check and confirm

The summary shows your answers and what we set up for you:

| Setting | What it means | Source |
| --- | --- | --- |
| Regime RF19 | The invoice tells the Revenue Agency you are *forfettario*. | [Law 190/2014, art. 1, para. 54-89](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190) |
| No VAT (Natura N2.2) | Services are "not subject to VAT", with the regime's mandatory sentence. | Law 190/2014, art. 1, para. 54-89 |
| No withholding tax | The invoice states it with the prescribed sentence. | Law 190/2014, art. 1, para. 67 |
| 4% INPS surcharge, if you choose it | Only for professionals in *Gestione separata*; worked out on the fee without the stamp duty (the cautious choice, to be confirmed). | [Law 662/1996, art. 1, para. 212](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1) |
| €2 stamp duty | On invoices over €77.47; you charge it to the customer (recommended) or pay it yourself. | [Presidential Decree 642/1972](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;642) |
| Numbering | Sequential with no gaps or duplicates, from the number you give; as an OpenFatture default it starts again from 1 every year. | [Presidential Decree 633/1972, art. 21](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21) |
| Healthcare services, with a healthcare fund and a yes | Invoices to private individuals do not go to the SdI: we prepare them as PDF, with a paper stamp duty when needed. | [Legislative Decree 81/2025, art. 2](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art2) |

Where the law is not entirely clear we use the more cautious choice, and the summary lists it under **Choices to confirm with your accountant**: for example Natura N2.2 on services to EU customers with a VAT number, the "Inversione contabile" note on the same invoices and, from 2027, the new legal references on invoices.

**Create my business** creates it in **test mode**: test invoices are never sent to the Revenue Agency. The first invoice is the next step.

## For developers

**I'm integrating OpenFatture** creates test companies with made-up data (flat-rate professional or trader, SRL, professional in the standard regime), always in test mode. It is switched on together with the test API keys.
