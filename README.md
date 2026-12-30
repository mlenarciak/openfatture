# OpenFatture

OpenFatture is an **open-source** Italian invoicing workspace with a React app, a Fastify API, shared TypeScript contracts and AWS CDK infrastructure. The RF19 workspace supports a complete **test** invoice from setup through simulated SdI delivery and correction.

OpenFatture è un progetto open source per la fatturazione elettronica in Italia. Il codice è disponibile con [licenza GNU AGPLv3](LICENSE).

[Guida in italiano](apps/docs/src/content/docs/it/guides/forfettario.md) · [English walkthrough](apps/docs/src/content/docs/en/guides/forfettario.md) · [API quickstart](apps/docs/src/content/docs/en/api/quickstart.mdx) · [OpenAPI](openapi/openapi.v1.yaml) · [Deployment record](docs/deployment.md)

## License and source

The [source code](https://github.com/mlenarciak/openfatture) is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). This covers the application, services, libraries, integration examples and deployment code. The software is distributed without warranty as described in the license.

Third-party materials retain their own terms, including the [DM Sans](apps/web/public/fonts/dmsans-OFL.txt) and [Manrope](apps/web/public/fonts/manrope-OFL.txt) fonts, the [W3C signature schema](packages/fatturapa/references/W3C-SOFTWARE-LICENSE.txt) and the [official exchange specifications](docs/references/fatturapa/README.md). The [terms of the hosted service](https://openfatture.com/termini) are separate.

Use synthetic examples in issues and pull requests. Keep invoices, fiscal identifiers, identity documents, keys and credentials private. See [SECURITY.md](SECURITY.md) for private reporting.

## Try the product

| Route | Best for | Data |
| --- | --- | --- |
| [Public demo](https://openfatture.com/demo) | Explore the sample dashboard, customers, draft XML and payments without an account | Synthetic records in the browser tab. Reset from the demo menu. No business API calls. |
| [Hosted sign-in](https://openfatture.com/login) | Invited users and existing members | Cognito and service storage. [Sign-up and first setup](apps/docs/src/content/docs/en/guides/registrazione-e-configurazione.md) depend on the enabled deployment features. |
| `npm run dev:pilot` | Exercise the RF19 app and real local `/v1` routes together | Shared in-memory test identity. API restart clears all pilot records. External VIES lookup is disabled. |
| `npm run dev` | Maintain the original `/api` demo and existing screens | Fictional records persisted in `apps/api/.data/openfatture.json` by default. |

Use fictional data for demonstrations. All pilot receipts are simulated. The examples never send a fiscal invoice.

## Run locally

Use Node.js 22.12+ and npm 10+. From a fresh checkout run the same dependency setup as CI and start the pilot.

```sh
npm ci --ignore-scripts
npm run deps:install-scripts -- --rebuild
npm run dev:pilot
```

The rebuild step also installs the FatturaPA worker’s separately locked PDF renderer with lifecycle scripts disabled. Install Poppler (`poppler-utils` on Debian) to run the independent PDF text checks locally.

Open [the local app](http://localhost:5173) and choose a route.

- **App walkthrough** — Start with no companies. Follow [La prima fattura in regime forfettario](http://localhost:5173/docs/it/guides/forfettario/) or [Your first flat-rate invoice](http://localhost:5173/docs/en/guides/forfettario/). Check the €1,042.00 total, save a draft, simulate a rejection, correct it and download the XML.
- **API walkthrough** — In a second terminal run `npm run pilot:verify`. This creates a separate company each time, validates and numbers invoice 7 and checks the XML, attempts and annual summary. Expect `"status":"delivered"` and `"livemode":false`. Reload the app to inspect it. The [curl walkthrough](http://localhost:5173/docs/en/api/quickstart/) uses Bash, curl 7.76+, jq and Node.js.
- **Scoped keys** — Run `npm run pilot:keys` to pass a single invoice between a CRM, order service, billing team, dispatcher and archive. Inspect the sandbox in **Developers** to see rotation and revocation. The [key guide](http://localhost:5173/docs/en/api/keys/) explains each permission.
- **Reference** — Search the [operation index](http://localhost:5173/docs/en/api/reference/), [error catalogue](http://localhost:5173/docs/en/api/errors/) and [FatturaPA code lists](http://localhost:5173/docs/it/reference/codes/). The [documentation workspace](apps/docs/README.md) explains how to build and check them.

The API listens on `http://127.0.0.1:3001`. The app proxies `/docs` to the docs server on port 4321. Set `WEB_PORT`, `API_PORT` and `DOCS_PORT` for parallel checkouts and use the same `API_PORT` in the sample terminal. Keep local demo servers on loopback. Stop them with Ctrl+C. A browser tab can retain unfinished setup answers until you clear them or finish setup.

The [product roadmap](docs/roadmap.md) ([sintesi in italiano](docs/roadmap.it.md)) and [architecture decisions](docs/adr/README.md) describe the long-term plan. For operating a channel see the [self-hosting guide](apps/docs/src/content/docs/en/guides/self-hosting-and-sdi.md).

## Change providers

Before closing access to Aruba, [check the annual invoice register against both exports](docs/srl-migration.md). The offline audit reports mismatches and review candidates. It has no provider credentials and writes no fiscal documents. The [supplier invoice guide](docs/srl-received.md) covers read-only reconciliation between the retiring provider, the new inbox and the purchase register.

## Work across businesses

Use **Studio** to switch between your own P.IVA and client companies. Each business keeps its own role, permissions, invoice counters and test data. From **Team**, an owner or admin can invite colleagues by verified email, choose permissions and review recent access changes. See [the collaboration guide](apps/docs/src/content/docs/en/guides/team-e-studio.md).

Open **Developers** to create a test credential, copy its secret once and run the first request with curl or Node.js. Choose a separate key for each system. Only a company owner can delegate invitations or key administration. See [API keys and delegation](apps/docs/src/content/docs/en/api/keys.md) and [the operation reference](https://openfatture.com/docs/en/api/reference/).

For a PHP back office, use [the outbox example](examples/php/README.md) to rehearse creation, approval, numbering, submission and receipt recovery with synthetic buyers. The test runner disconnects PHP from the network and calls a local Fastify instance over a pipe.

## Choose one company or a shared application

These flags apply to the legacy `/api` workspace. Access to `/v1` follows [account and company roles](apps/docs/src/content/docs/en/api/requests.md) independently. Multi-tenant mode defaults to `true`. The API checks the verified user's stored membership for every company selection. Merely sending a company header does not grant access.

For one local demo company, run:

```sh
MULTI_TENANT=false SELF_HOSTED_COMPANY_ID=company_demo npm run dev
```

Also set `features.multiTenant` to `false` in `apps/web/public/config.json` to hide company switching. For AWS, CDK generates matching frontend and backend settings. Replace `openfatture-dev` with your own development profile in the examples below.

```sh
AWS_PROFILE=openfatture-dev npm run infra:synth -- -c stage=dev
AWS_PROFILE=openfatture-dev npm run infra:synth -- -c stage=dev -c multiTenant=false -c selfHostedCompanyId=company_acme
```

Build the web assets before synthesizing. A single-company deployment still requires authentication and membership in its pinned company. Changing the flag does not migrate or delete data.

## Deploy on AWS

The hosted service runs in **eu-south-1 (Milan)**. For your own deployment, substitute a profile for an AWS account you control. Review the selected account, region and CDK plan before deploying.

```mermaid
flowchart LR
  Browser["TanStack web app"] --> CF["CloudFront + private S3 with the app and /docs"]
  Browser --> Demo["Public demo · synthetic per-tab browser storage"]
  Browser --> Auth["Cognito login / PKCE"]
  Browser --> API["API Gateway + Fastify Lambda"]
  API --> XML["Isolated FatturaPA renderer and validator"]
  API --> Ledger["DynamoDB · memberships, profiles, invoices and jobs"]
  API --> Files["Private S3 artifacts"]
  Ledger --> Router["Stream router and scheduler"]
  Router --> Queue["SQS / dead-letter queue"]
  Queue --> Worker["Provider worker · simulated receipts in test mode"]
  Worker --> Ledger
  Worker --> Files
  SdITest["SdI TEST callbacks"] --> ALB["Separate ALB · mutual TLS + TEST peer pin"]
  ALB --> Receiver["Fargate SOAP receiver"]
  Receiver --> Inbox["Isolated encrypted TEST inbox"]
```

Read the [AWS architecture overview](docs/aws-review.md) for the deployment model, the [deployment record](docs/deployment.md) for the live production service, and the [deployment runbook](infra/README.md) for deployment and operations. The repository's CI checks and synthesizes without deploying.

```sh
npm run check
AWS_PROFILE=openfatture-dev AWS_REGION=eu-south-1 npm run infra:synth -- -c stage=dev
AWS_PROFILE=openfatture-dev AWS_REGION=eu-south-1 npm run infra:diff -- -c stage=dev
# After reviewing bootstrap permissions and the diff:
AWS_PROFILE=openfatture-dev AWS_REGION=eu-south-1 npm run infra:deploy -- -c stage=dev
```

The deployment outputs the web URL, API URLs, user pool and table identifiers. For the RF19 workspace, follow [hosted sign-up and onboarding](apps/docs/src/content/docs/en/guides/registrazione-e-configurazione.md). The [operator provisioning commands](apps/api/README.md) create legacy `/api` companies and memberships. Keep demonstration invoices out of production.

Enable the public browser demo with `-c publicDemo=true` on **synth, diff and deploy**. It defaults to disabled for self-hosted deployments and does not alter API authorization. The public OpenFatture instance records it, with the rest of its context, in `infra/deploy/prod.context.json` and deploys only through `npm run deploy:prod` ([infra/README.md](infra/README.md#production-deploy-profile-and-preflight)); a hand-typed `-c stage=prod` deploy is refused.

## Commands and layout

The [RF19 validation record](docs/validation-rf19.md) maps the main journeys to repeatable tests, expected totals and known limits. See the [production record](docs/deployment.md#release-status-and-verification) for the separately verified deployment state.

| Command | Purpose |
| --- | --- |
| `npm run dev:pilot` | Start the disposable RF19 workspace, API and docs |
| `npm run pilot:verify` | Run the [Node.js scenario](apps/docs/public/examples/forfettario.mjs) against the running local pilot |
| `npm run pilot:keys` | Run the [scoped key example](apps/docs/public/examples/team-keys.mjs) in a fresh sandbox on the running local pilot |
| `npm run dev` | Start the original local demo, API and docs |
| `npm run docs:site` | Check links, language parity and fiscal sources after building docs |
| `npm run test:operations` | Exercise the API tests and verify that each OpenAPI operation returned its documented success and redirect statuses plus a client error |
| `npm run check` | Type-check, lint the web app, run unit/API/infra tests, build, and check the web bundle budget |
| `npm run lint` | The web app's rule against hard-coded UI text: every string is in the IT/EN catalogues ([apps/web/README.md](apps/web/README.md#text-and-languages-iten)) |
| `npm run web:budget` | Gzip size one visitor downloads, and the first load, against `apps/web/bundle-budget.json` (each at most +15 KiB over the recorded baseline: PR-40's build since PR-40, PR-30's before it, main before PR-16 until PR-30); needs a web build |
| `npm run openapi:web` | Regenerate the web app's typed `/v1` client types from `openapi/openapi.v1.yaml`; `openapi:web:check` runs in CI |
| `npm run openapi:gen` | Regenerate the committed `/v1` contract, `openapi/openapi.v1.yaml`, from the route schemas; `openapi:check` and `openapi:lint` (Spectral house rules) run in CI ([apps/api/README.md](apps/api/README.md#v1-the-public-contract)) |
| `npm run test:e2e` | Browser tests including the docs and the executed Bash example. Install Chromium with `npx playwright install chromium`. Requires Bash, curl 7.76+ and jq. |
| `npm run sdi:check` | Offline official-source checks and integration readiness report; never sends fiscal data |
| `npm run sdi:certificates -- --help` | Read-only certificate, key-match, CA-chain and TEST-peer verification; no network requests |
| `npm run sdi:test-send -- --help` | Operator tool for the SdICoop interoperability tests: builds a WST01, WST02 or WST04 file and sends it to SdI **TEST** only with `--send` (dry run otherwise) ([guide](docs/sdi-interoperability.md#running-the-sdicoop-interoperability-tests)) |
| `npm run sdi:test-send -- pa --help` | [Six optional FatturaPA rows](docs/sdi-interoperability.md#optional-fatturapa-tests) with signed TEST samples, PA outcomes and callback checks |
| `npm run sdi:test-inbox` | Read-only list of what the SdI TEST receiver stored (AWS CLI, caller's credentials) |
| `npm run test:integration` | Offline XML/SMTS tests; Python 3.10+, `scripts/sdi-requirements.txt` and npm dependencies required for full coverage |
| `npm run fatturapa:oracle` | Python lxml checks every `packages/fatturapa` fixture against XSD 1.2.3 and 1.2.4 ([packages/fatturapa/README.md](packages/fatturapa/README.md#fixtures-and-the-ci-oracle)) |
| `npm run infra:synth -- -c stage=dev` | Generate CloudFormation locally |
| `npm run infra:diff -- -c stage=dev` | Review target-account changes |
| `npm run provision -- --company-file ./company.json --subject <sub>` | Create a legacy `/api` company and membership. Requires `TABLE_NAME` and AWS credentials |
| `npm run membership -- --action grant --company-id <id> --subject <sub> --role viewer` | Grant access to a legacy company. Use `--action revoke` without `--role` to revoke |

| Directory | Contents |
| --- | --- |
| `apps/web` | Italian and English app with Vite, React, TanStack Router, Query and Table |
| `apps/docs` | Italian and English guides and generated API reference at `/docs/{it,en}/` |
| `apps/api` | Fastify service, Lambda adapter, local/DynamoDB persistence, authorization |
| `apps/sdi-gateway` | TEST-only SOAP callback receiver, pinned official WSDL/XSD and isolated durable inbox |
| `apps/fatturapa-worker` | The Lambda with no data access that validates and renders FatturaPA for the API (`/v1/fatturapa/*`) |
| `packages/domain` | Fiscal vocabulary: code lists, decimal money, identifiers, parties, fiscal profiles, sanitiser; the legacy request contracts |
| `packages/fatturapa` | FatturaPA renderer, vendored XSD 1.2.3/1.2.4, WebAssembly XSD validation and the SdI-equivalent L1 checks |
| `packages/providers` | Provider SPI, transmission attempts and the derived status, rate budgets and the send queue, the environment matrix, and the sandbox SdI simulator ([README](packages/providers/README.md)) |
| `packages/storage` | The key-value storage port (DynamoDB and memory) and its contract suite; keys and tenants live in `apps/api/src/repo` |
| `infra` | Retained data/identity stack, application stack and optional SdI TEST gateway |
| `docs` | Roadmap, decision records, validation, deployment and integration research |
| `docs/references/sdicoop` | Official v1.5 protocol schemas/WSDL and source checksums |

## Integration readiness

For an invoice issued through a previous provider, [check the historical sale and receipt evidence offline](docs/srl-legacy-evidence.md) before considering a correction. The check never creates, imports or resends the original. Route historical `SoggettoEmittente=CC` files through the separate [commission evidence review](docs/srl-commission-review.md).

The RF19 workspace creates test documents and processes simulated receipts. Its canonical XML is marked as a test document. The original workspace’s “Ready” state refers to local preparation. The hosted **direct SdICoop API** requires a deployed channel, operator-verified company and active mandate. Incoming supplier files additionally require a verified B2B code. Follow the [operator runbook](infra/SDI-PRODUCTION.md) and [API guide](apps/docs/src/content/docs/en/api/sdicoop.md). General imports, signed SMTS requests and statutory preservation are outside this workflow.

The [SdI integration testing checklist](apps/docs/src/content/docs/en/guides/sdi-integration-testing.md) separates offline tests, provider simulations and accredited-channel tests, and lists the exact blockers for each. The [product research](docs/product-research.md) maps delivered features to the Agenzia documentation and uses Fatture in Cloud as a feature reference only. OpenFatture never calls the Fatture in Cloud API ([ADR-0012](docs/adr/0012-no-fatture-in-cloud-api.md)): the former read-only company-list adapter was removed, and migration from Fatture in Cloud is file-based only. Provider connectors, provider writes and webhook synchronization are not implemented.

The separate [SdI TEST receiver](apps/sdi-gateway/README.md) supports the eight receiving/notification SOAP operations, persists quarantined attachments before acknowledging, and checks the incoming TEST peer through mutual TLS and an exact certificate pin. It does not send invoices or import received files into company records. Its optional AWS stack has separate certificate/trust prerequisites and recurring costs; follow the [gateway runbook](infra/SDI-TEST-GATEWAY.md). The application's certificate and endpoint status is visible only to administrators of the configured operator tenant. The public demo never receives that metadata.

The original `/api` workspace uses versioned per-company aggregates with a 350 KB application ceiling and a single-process local JSON store. The `/v1` workspace uses the [per-record repository](apps/api/README.md#storage-the-repository-layer) and separate test and live partitions. Check [fiscal scope and unsupported cases](apps/docs/src/content/docs/en/guides/forfettario.md) before relying on an example.
