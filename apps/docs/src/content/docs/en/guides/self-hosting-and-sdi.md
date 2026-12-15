---
title: Self-hosting and your own SdI recipient code
description: Choose a receiving route, distinguish identifiers, separate legacy company settings from v1 and plan a cutover.
sidebar:
  order: 5
migrated_from: docs/self-hosting-and-sdi.md
fiscal: true
last_reviewed: 2026-12-15
sources:
  - https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html
  - https://www.fatturapa.gov.it/export/documenti/Specifiche_tecniche_del_formato_FatturaPA_V1.3.1.pdf#page=9
  - https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=1
  - https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html
---
:::caution[For the company administrator]
Running OpenFatture and operating a channel to Italy’s exchange system (SdI) are separate decisions. The app’s test workspace neither registers a receiving address nor activates a production channel. For an invoice exercise start with [the local pilot](/docs/en/api/quickstart/).
:::

## Choose who handles reception

| Goal | Route | Evidence to keep |
| --- | --- | --- |
| Receive through an existing provider | Obtain the provider’s recipient code and agree how your company accesses the files | Agreement, verified company mapping, access to incoming invoices and receipts |
| Operate your own channel | Assign an authorized portal operator and an IT owner for accreditation, availability and recovery | Approved receiving channel, agreement, assigned code, successful end-to-end reception and reconciliation |
| Run a test workspace for several people | Configure company roles and verify access boundaries | Membership and isolation tests. No channel change required for a local simulation |

The [Italian Revenue Agency’s e-invoicing guide](https://www1.agenziaentrate.gov.it/web_app_entrate/fatturazione_elettronica.html) explains delivery, registering an address and using an intermediary. Use the [official portal help](https://assistenzafe.agenziaentrate.gov.it/FatturazioneUIKIT/index.html) for current screens. This guide does not establish a specific organization’s accreditation status.

## Keep the identifiers separate

- **Partita IVA** identifies an Italian VAT registration. `cmp_…` identifies a company inside the OpenFatture API.
- **Codice destinatario** is the seven-character B2B delivery code of a receiving channel. A provider can supply a code. A taxpayer’s VAT number cannot serve as this code.
- **Codice ufficio** identifies the public administration office in a PA invoice. It has six characters. The FatturaPA [format specification](https://www.fatturapa.gov.it/export/documenti/Specifiche_tecniche_del_formato_FatturaPA_V1.3.1.pdf#page=9) and [ordinary invoice field table](https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.3/Rappresentazione-tabellare-fattura-ordinaria.pdf#page=1) describe the distinction.

On an outgoing invoice use the **customer’s** delivery details. Registering **your business’s** preferred address for incoming invoices is a separate portal task. Never register the simulator codes from the examples.

## Use a provider

1. Confirm which legal entity, receiving channel and service the agreement covers. Ask how to retrieve the original files, delivery metadata, corrections and historical records.
2. An authorized operator selects the correct taxpayer in [Fatture e Corrispettivi](https://ivaservizi.agenziaentrate.gov.it/) and checks the current receiving address. Record it before an approved change. Use the current registration procedure and keep the confirmation.
3. Agree a cutover time. Check reception against the supplier’s reference, reconcile old and new channels, and keep a rollback contact. Review retention and legal archiving separately.
4. Verify any required software integration independently. This release has no general live provider connector. Migration from Fatture in Cloud is file-based. OpenFatture does not call its API.

## Operate a direct channel

Use the [official accreditation system](https://accreditamento.fatturapa.gov.it/) with the authorized operator. Confirm the organization, role, direction of exchange and current test plan before arranging any change. An OpenFatture role grants no portal delegation.

The IT team needs the applicable transport interfaces, protected credentials, certificate renewal and revocation handling, monitoring, recovery procedures and a plan to reconcile each file and notification. The business JSON API cannot receive SdICoop SOAP messages. The project’s separate **TEST** receiver quarantines test files. It does not import a fiscal invoice into the workspace.

Follow the current portal process for tests, the service agreement and activation. For a receiving channel, requesting a B2B recipient code and registering the taxpayer’s delivery address are separate steps. Before moving suppliers, verify the approved direction, actual reception, processing and access to the original files. See the [integration checklist](/docs/en/guides/sdi-integration-testing/).

## Configure OpenFatture for one company or many

The original `/api` workspace has the following settings. Its server enforces the company pin and membership. Hiding a browser control alone cannot restrict access.

| Setting | Multiple companies | One self-hosted company |
| --- | --- | --- |
| API `MULTI_TENANT` | `true` (default) | `false` |
| API `SELF_HOSTED_COMPANY_ID` | Omit | Required, for example `company_demo` locally |
| Web `features.multiTenant` | `true` | `false` |
| CDK context | `-c multiTenant=true` | `-c multiTenant=false` and `-c selfHostedCompanyId=company_acme` |

Changing these flags does not migrate, merge or delete records. Check the authenticated membership separately. The `/v1` API uses its own [account and company permissions](/docs/en/api/requests/). Verify the intended memberships via `GET /v1/me` and test a second company. Do not rely on the legacy flag to restrict `/v1`. The disposable `dev:pilot` command intentionally ignores hosted storage and company pin settings.

## Troubleshoot a missing invoice

| Symptom | First check |
| --- | --- |
| Company absent in the portal | Selected taxpayer and operator authorization |
| Cannot request a recipient code | Receiving direction, channel status and permissions |
| Supplier still uses the former service | Registered address, cutover time and original routing data |
| An invoice appears in the provider inbox only | Whether any import and reconciliation process is configured |
| Workspace is empty | Correct app environment, company membership and mode |
| Bulk requests wait for configuration | SMTS is a separate integration with its own authorizations and signing. Local requests stay as drafts. |

Keep private keys, individual credentials and signing codes out of tickets and browser setup. Record the responsible company contact, IT owner and accounting contact before any cutover.
