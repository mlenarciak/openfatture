---
title: Where to start
description: Choose an environment, find out where your data lives and pick a guide for your task.
sidebar:
  order: 1
---
To try a flat-rate invoice, use the hosted test workspace with an invitation or start the app on your own computer. To explore with ready-made examples, try the public demo.

| Goal | Where to go | Where the data lives |
| --- | --- | --- |
| Explore a populated demo | **Try the demo** at `/demo`, when enabled | In the browser. Resetting the demo discards your changes. |
| Set up a business by invitation | `/signup`, then `/login` | In the hosted service. The test profile is separate from operational records. |
| Try the RF19 app with the API | `npm run dev:pilot` in the project directory | In local server memory, shared by its users. Restarting the server clears it. |

Use test data. The calculator on the landing page shows how amounts change. It creates no customer or invoice. The public demo includes sample payments and has different features from the RF19 workspace. Changes stay in their own environment.

For an S.r.l., [check VAT, stamp duty and registers](/docs/en/guides/srl/) with three company examples.

For client portfolios and employee access, see [Your team and Studio](/docs/en/guides/team-e-studio/).

Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.

## If you issue invoices

1. Follow [sign-up and setup](/docs/en/guides/registrazione-e-configurazione/). Gather the sender’s tax details, pension scheme and numbering information.
2. On **Home**, check the business name and test mode. If you have access to several businesses, select the one you want before opening **Customers**, **Invoices** or **Profile**.
3. Have your customer’s address and applicable identifiers ready. If you have a **recipient code** or a PEC certified mailbox, use the corresponding delivery field. Follow the [complete €1,000 exercise](/docs/en/guides/forfettario/).
4. Check the timeline for the individual invoice. The [invoice lifecycle](/docs/en/guides/invoice-lifecycle/) explains drafts, pending attempts, rejection and failed delivery.

If you only have read actions, check your role. If you see an earlier workspace with different features after signing in, check your account and environment. Avoid creating a duplicate business to try to recover a missing invoice.

## If you integrate or run the service

- [Make a local request with Node.js or curl](/docs/en/api/quickstart/) and compare the result in the app.
- [Look up operations and schemas](/docs/en/api/reference/) or search the [FatturaPA code lists](/docs/en/reference/codes/).
- When self-hosting, distinguish [a provider’s code from your own channel](/docs/en/guides/self-hosting-and-sdi/). A test profile registers no delivery address with the Italian Revenue Agency.
- Before an external test, use the [SdI checklist](/docs/en/guides/sdi-integration-testing/). The local simulation requires no accreditation and does not activate production sending.
