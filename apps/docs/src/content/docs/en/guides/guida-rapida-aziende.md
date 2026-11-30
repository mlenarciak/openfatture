---
title: 'Company quick guide (in Italian)'
description: "Summary of the Italian quick guide: the two routes for a company that runs OpenFatture on its own servers."
translation_pending: true
translation_issue: https://github.com/mlenarciak/openfatture/issues/11
---
:::note[Translation pending]
The full quick guide exists only in Italian for now: [La guida rapida per la tua azienda](/docs/it/guides/guida-rapida-aziende/). This page summarises it. The translation is tracked in [issue #11](https://github.com/mlenarciak/openfatture/issues/11).
:::

The Italian guide covers four questions:

- **Receive invoices through a provider:** ask the provider for its seven-character recipient code and register it in Fatture e Corrispettivi.
- **Get a code for a channel your company runs:** complete accreditation, the technical tests and production activation in the Sistema di Accreditamento, then request the B2B recipient code.
- **Download historical data in bulk:** the bulk services (SMTS) need a separate authorisation and qualified signing.
- **What your technician configures in OpenFatture:** one company (`MULTI_TENANT=false` and `SELF_HOSTED_COMPANY_ID`) or several (`MULTI_TENANT=true`, with an authorisation per user and company). Production is disabled: installing the app does not accredit a channel or create a code.

The complete English material is in [Self-hosting and your own SdI recipient code](/docs/en/guides/self-hosting-and-sdi/).
