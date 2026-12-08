# OpenFatture

A TypeScript workspace for Italian invoicing: a TanStack React application, a Fastify API, shared validated contracts and AWS CDK infrastructure. Supports a shared multi-company deployment or one self-hosted company through a server-enforced feature flag.

Application: **https://openfatture.com/**. The public demo needs no account; company workspaces use invited Cognito users. See the [deployment record](docs/deployment.md) for deployment status and domain setup. The product plan is the [roadmap](docs/roadmap.md) ([sintesi in italiano](docs/roadmap.it.md)); decisions are recorded as [ADRs](docs/adr/README.md).

## Try the product

Choose **Prova la demo** on the home page, or open **[/demo](https://openfatture.com/demo)**. Create a sample client, prepare a document, download draft XML and record an incasso. Each browser tab has its own synthetic workspace, stored in `sessionStorage`; it survives reloads until the browser clears that session. **Ripristina demo** restores the examples and **Esci dalla demo** returns to the public page. Browser tabs duplicated by the browser can initially copy session storage, then evolve separately. Use fictional data only.

The public demo runs entirely in the browser. Its data operations never call the production API or fiscal providers. It is separate from both a real company account and an SdI test environment. Open **[/login](https://openfatture.com/login)** for company access, first-login instructions and password recovery guidance. A successful login without assigned company membership shows onboarding instructions.

The interface uses shadcn/ui, the supplied neutral/purple theme, square corners and a persistent light/dark preference. Documents and tables retain keyboard navigation and forms use accessible labels and modal focus management.

**Start with the [self-hosting and SdI guide](apps/docs/src/content/docs/en/guides/self-hosting-and-sdi.md)** for plain-language instructions on the Agenzia portals, requesting your own recipient code, using an existing provider and enabling mass services.

**In italiano:** [Guida rapida per le aziende](apps/docs/src/content/docs/it/guides/guida-rapida-aziende.md).

The guides are published on the docs site at `https://openfatture.com/docs/` (Italian and English, [source and conventions](apps/docs/README.md)); `npm run dev` serves it at `http://localhost:5173/docs/it/` and `/docs/en/`.

## Run locally

Use Node.js 22.12+ and npm 10+. No AWS credentials or external invoicing account is needed for the local demo.

```sh
npm ci
npm run dev
```

Open **http://localhost:5173**. The API listens on **http://127.0.0.1:3001**. Set `WEB_PORT` and `API_PORT` to run several checkouts side by side; Playwright uses `E2E_WEB_PORT` and `E2E_API_PORT` and fails fast if either port is taken. The explicitly labeled demo has fictional company data and persists changes in `apps/api/.data/openfatture.json`. Stop the server and remove that local file to reset the demo.

Create customers and draft documents, search/filter invoices, prepare them locally, download draft XML, record payments and save mass-service request drafts. The dashboard updates from API records. API errors are displayed; the browser does not substitute sample data for a failed request.

The local API demo binds to loopback and is limited to localhost. The separate browser-only demo is available at `/demo` when `features.publicDemo` is enabled. Production always uses Cognito for API access; it never falls back to anonymous API authentication.

## Choose one company or a shared application

Multi-tenant mode defaults to `true`. The API checks the verified user's stored membership for every company selection. Merely sending a company header does not grant access.

For one local demo company, run:

```sh
MULTI_TENANT=false SELF_HOSTED_COMPANY_ID=company_demo npm run dev
```

Also set `features.multiTenant` to `false` in `apps/web/public/config.json` to hide company switching. For AWS, CDK generates matching frontend/backend settings:

```sh
AWS_PROFILE=dlt npm run infra:synth -- -c stage=dev
AWS_PROFILE=dlt npm run infra:synth -- -c stage=dev -c multiTenant=false -c selfHostedCompanyId=company_acme
```

Build the web assets before synthesizing. A single-company deployment still requires authentication and membership in its pinned company. Changing the flag does not migrate or delete data.

## Deploy on AWS

The reviewed target is the `dlt` AWS profile in **eu-south-1 (Milan)**. The new application uses its own resources and does not depend on the existing DLT MySQL database or VPC.

```mermaid
flowchart LR
  Browser["TanStack web app"] --> CF["CloudFront + private S3"]
  Browser --> Demo["Public demo: synthetic per-tab browser storage"]
  Browser --> Auth["Cognito login / PKCE"]
  Browser --> API["API Gateway JWT + Fastify Lambda"]
  API --> Membership["DynamoDB memberships and company records"]
  Future["Future accredited transport adapter"] -.-> Queue["SQS / dead-letter queue"]
  Future -.-> Files["Private S3 artifacts"]
  SdITest["SdI TEST callbacks"] --> ALB["Separate ALB: mutual TLS + TEST peer pin"]
  ALB --> Receiver["Fargate SOAP receiver"]
  Receiver --> Inbox["Isolated encrypted TEST inbox"]
```

Read the [AWS review](docs/aws-review.md) for the initial account inspection, the [deployment record](docs/deployment.md) for the live production service, and the [deployment runbook](infra/README.md) for deployment and operations. The repository's CI checks and synthesizes without deploying.

```sh
npm run check
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:synth -- -c stage=dev
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:diff -- -c stage=dev
# After reviewing bootstrap permissions and the diff:
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:deploy -- -c stage=dev
```

The deployment outputs the web URL, API URL, user pool and table identifiers. Invite a Cognito user and provision an empty company linked to that user's `sub` using the [API onboarding instructions](apps/api/README.md). Do not seed production with demonstration invoice data.

Enable the public browser demo with `-c publicDemo=true` on **synth, diff and deploy**. It defaults to disabled for self-hosted deployments and does not alter API authorization. The public OpenFatture instance records it, with the rest of its context, in `infra/deploy/prod.context.json` and deploys only through `npm run deploy:prod` ([infra/README.md](infra/README.md#production-deploy-profile-and-preflight)); a hand-typed `-c stage=prod` deploy is refused.

## Commands and layout

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start API and web app together |
| `npm run check` | Type-check, lint the web app, run unit/API/infra tests, build, and check the web bundle budget |
| `npm run lint` | The web app's rule against hard-coded UI text: every string is in the IT/EN catalogues ([apps/web/README.md](apps/web/README.md#text-and-languages-iten)) |
| `npm run web:budget` | Gzip size one visitor downloads, and the first load, against `apps/web/bundle-budget.json` (each at most +15 KiB over the recorded baseline: PR-40's build since PR-40, PR-30's before it, main before PR-16 until PR-30); needs a web build |
| `npm run openapi:web` | Regenerate the web app's typed `/v1` client types from `openapi/openapi.v1.yaml`; `openapi:web:check` runs in CI |
| `npm run openapi:gen` | Regenerate the committed `/v1` contract, `openapi/openapi.v1.yaml`, from the route schemas; `openapi:check` and `openapi:lint` (Spectral house rules) run in CI ([apps/api/README.md](apps/api/README.md#v1-the-public-contract)) |
| `npm run test:e2e` | Browser workflow tests; install Chromium with `npx playwright install chromium` first |
| `npm run sdi:check` | Offline official-source checks and integration readiness report; never sends fiscal data |
| `npm run sdi:certificates -- --help` | Read-only certificate, key-match, CA-chain and TEST-peer verification; no network requests |
| `npm run sdi:test-send -- --help` | Operator tool for the SdICoop interoperability tests: builds a WST01, WST02 or WST04 file and sends it to SdI **TEST** only with `--send` (dry run otherwise) ([guide](apps/docs/src/content/docs/en/guides/sdi-integration-testing.md#running-the-sdicoop-interoperability-tests)) |
| `npm run sdi:test-inbox` | Read-only list of what the SdI TEST receiver stored (AWS CLI, caller's credentials) |
| `npm run test:integration` | Offline XML/SMTS tests; Python 3.10+, `scripts/sdi-requirements.txt` and npm dependencies required for full coverage |
| `npm run fatturapa:oracle` | Python lxml checks every `packages/fatturapa` fixture against XSD 1.2.3 and 1.2.4 ([packages/fatturapa/README.md](packages/fatturapa/README.md#fixtures-and-the-ci-oracle)) |
| `npm run infra:synth -- -c stage=dev` | Generate CloudFormation locally |
| `npm run infra:diff -- -c stage=dev` | Review target-account changes |
| `npm run provision -- --company-file ./company.json --subject <sub>` | Create initial production company/membership; requires `TABLE_NAME` and AWS credentials |
| `npm run membership -- --action grant --company-id <id> --subject <sub> --role viewer` | Grant a user access to an existing company; use `--action revoke` without `--role` to revoke |

| Directory | Contents |
| --- | --- |
| `apps/web` | Vite, React, TanStack Router, Query and Table; Italian UI |
| `apps/api` | Fastify service, Lambda adapter, local/DynamoDB persistence, authorization |
| `apps/sdi-gateway` | TEST-only SOAP callback receiver, pinned official WSDL/XSD and isolated durable inbox |
| `apps/fatturapa-worker` | The Lambda with no data access that validates and renders FatturaPA for the API (`/v1/fatturapa/*`) |
| `packages/domain` | Fiscal vocabulary: code lists, decimal money, identifiers, parties, fiscal profiles, sanitiser; the legacy request contracts |
| `packages/fatturapa` | FatturaPA renderer, vendored XSD 1.2.3/1.2.4, WebAssembly XSD validation and the SdI-equivalent L1 checks |
| `packages/providers` | Provider SPI, transmission attempts and the derived status, rate budgets and the send queue, the environment matrix, and the sandbox SdI simulator ([README](packages/providers/README.md)) |
| `packages/storage` | The key-value storage port (DynamoDB and memory) and its contract suite; keys and tenants live in `apps/api/src/repo` |
| `infra` | Retained data/identity stack, application stack and optional SdI TEST gateway |
| `docs` | Company onboarding, integration research and AWS review |
| `docs/references/sdicoop` | Official v1.5 protocol schemas/WSDL and source checksums |

## Integration readiness

This release provides a working preparation and management application. **It does not submit or receive fiscal invoices, sign SMTS requests or provide compliant conservation.** “Ready” means prepared locally. Exported invoice XML is a draft and is not certified against the current FatturaPA rules. Mass jobs remain `awaiting_configuration`.

The [SdI integration testing checklist](apps/docs/src/content/docs/en/guides/sdi-integration-testing.md) separates offline tests, provider simulations and accredited-channel tests, and lists the exact blockers for each. The [product research](docs/product-research.md) maps delivered features to the Agenzia documentation and uses Fatture in Cloud as a feature reference only. OpenFatture never calls the Fatture in Cloud API ([ADR-0012](docs/adr/0012-no-fatture-in-cloud-api.md)): the former read-only company-list adapter was removed, and migration from Fatture in Cloud is file-based only. Provider connectors, provider writes and webhook synchronization are not implemented.

The separate [SdI TEST receiver](apps/sdi-gateway/README.md) supports the eight receiving/notification SOAP operations, persists quarantined attachments before acknowledging, and checks the incoming TEST peer through mutual TLS and an exact certificate pin. It does not send invoices or import received files into company records. Its optional AWS stack has separate certificate/trust prerequisites and recurring costs; follow the [gateway runbook](infra/SDI-TEST-GATEWAY.md). The application's certificate and endpoint status is visible only to administrators of the configured operator tenant. The public demo never receives that metadata.

Production storage currently keeps each company's records in a versioned aggregate with a 350 KB application ceiling. Conditional writes prevent lost updates. Split storage into per-record items before higher-volume operation. Local JSON storage supports one API process. VAT handling is limited to the supported domestic rates; see the API documentation for fiscal scope.
