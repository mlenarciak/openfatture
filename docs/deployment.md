# Production deployment

Deployed on **12 November 2026**, in the DLT AWS account through profile `dlt`, Region `eu-south-1` (Milan). Record last reviewed on **30 November 2026**; the plan for the next releases is the [roadmap](roadmap.md) (sintesi in [italiano](roadmap.it.md)).

> [!WARNING]
> **The SdI TEST peer pin expires on 5 December 2026 at 10:24:02 UTC.** From that moment the TEST listener, which rejects expired client certificates, and the receiver's exact pin refuse every SdI TEST call, so interoperability testing stops until the pin is rotated. Rotation needs the replacement SdI TEST certificate from the official accreditation material, a review of its chain and SHA-256, and an owner-approved `Openfatture-prod-SdiTest` deploy that pins the old and the new leaf during the overlap (roadmap PR-06; [rotation steps](../infra/SDI-TEST-GATEWAY.md#verification-and-rotation)). If no replacement arrives in time, accept the TEST downtime. Until PR-06 is deployed, leave the receiver task running: after expiry it fails closed and accepts nothing. Once PR-06 is deployed, scale it down by setting `sdiReceiverDesiredCount=0` in an owner-approved `Openfatture-prod-SdiTest` deploy ([ADR-0009](adr/0009-sdi-test-stack-and-desired-count.md)). Never change the ECS service by hand (for example with `aws ecs update-service`): that drifts from CloudFormation and bypasses the [deploy boundary](#deploy-boundary). Production data and the application are not affected.

| Component | Current value |
| --- | --- |
| Application | https://openfatture.com/ |
| Public demo | https://openfatture.com/demo — no account required |
| Company sign-in | https://openfatture.com/login |
| Company guide | https://openfatture.com/guida.html |
| SdI testing checklist | https://openfatture.com/sdi-integration-testing.html |
| API | https://0yody6y044.execute-api.eu-south-1.amazonaws.com |
| Health | https://0yody6y044.execute-api.eu-south-1.amazonaws.com/health |
| Cognito pool | `eu-south-1_7hc8dlCAU` |
| Company table | `Openfatture-prod-Data-LedgerB7379752-XVG005IPDKFK` |
| CloudFront distribution | `E18P5ZRV3ZZWC4` |
| Deployment mode | `MULTI_TENANT=true`; production Cognito authentication; public browser demo enabled |
| CloudFormation | `Openfatture-prod-Data`: `CREATE_COMPLETE`; `Openfatture-prod-App`: `UPDATE_COMPLETE`; `Openfatture-prod-SdiTest`: `CREATE_COMPLETE` |

Both stacks completed through CloudFormation using the reviewed, frozen production assembly. The initial CDK bootstrap used the standard CloudFormation execution role with `AdministratorAccess`, no externally trusted accounts, and termination protection. The production data stack also has termination protection. Existing DLT application resources were not changed.

Live checks confirmed HTTP 200 for the application, both runtime configuration and guide, SPA deep links, and API health. An unauthenticated request to `/api/companies` returns HTTP 401. The deployed application opens Cognito's sign-in page with a PKCE authorization request. No demonstration data was loaded into production and no fiscal requests were sent.

## Public product update

Updated on 12 November 2026 with the shadcn neutral/purple theme, square corners, light/dark mode, public landing page, explicit sign-in entry and browser-only demo. The reviewed CloudFormation diff changed only `WebDeployment` asset/configuration keys. The retained data stack, API, Cognito settings and IAM permissions had no changes. Deployed from the frozen production assembly with `-c stage=prod -c publicDemo=true`.

The demo stores synthetic examples in each tab's session storage. Client/document creation, draft XML download, payment recording and reset operate without production API requests. Starting the demo clears the tab's existing access token; it does not create an account or company. Cognito membership is still required for real company data. The flag defaults to disabled for new self-hosted installations. For this public instance it is recorded in [`infra/deploy/prod.context.json`](../infra/deploy/prod.context.json), which every production deploy uses through `npm run deploy:prod`.

Live Chromium smoke checks passed after rollout: public entry, anonymous demo, XML download, reset/exit, mobile sign-in layout and the real hosted Cognito login page. Demo activity generated **zero API requests** and there were no browser JavaScript errors. Protected API access still returned 401, health and the public testing guide returned 200. No production user login or fiscal transmission was performed.

Local validation passed the unit, API, domain and infrastructure tests, the Chromium workflows and accessibility checks, and seven offline SdI contract tests with pinned lxml; the current counts are under [Validation and CI status](#validation-and-ci-status). The full scope and remaining limits are recorded in [validation.md](validation.md). SdI/provider transmission, receipt handling, qualified signing and compliant preservation remain outside this release; see the public testing checklist.

## Validation and CI status

Checked on **30 November 2026** at `origin/main` `39c5ae6`, without deploying:

| Check | Result |
| --- | --- |
| `npm run check` (typecheck, unit tests, builds) | **117 tests passed**: API 33 (including 12 synthetic PKI verifier cases), SdI TEST gateway 42, web 29, domain 5, infrastructure 8 |
| `npm run test:e2e` (Chromium) | **11 tests passed**: the eight public, demo and workspace workflows and three operator-readiness scenarios, with axe accessibility checks |
| `npm run test:integration` | **7 offline SdI contract tests passed** |
| `npm run sdi:check` | Passed; it reports connected SdI testing as not ready, by design |
| `npm run infra:synth` | Passed with placeholder account `111111111111` |

GitHub Actions CI had failed on `main` since 12 November because of two test-fixture problems, not product defects: the synthetic SdI peer certificate that the gateway tests read was never committed, and the expired-certificate fixture used an `openssl` option that newer OpenSSL releases reject. **PR #1 restored CI**, and the `Check` workflow is green on `main` from `39c5ae6`. CI runs on pushes to `main` and on pull requests and never deploys.

## Deploy boundary

Every production change follows these rules ([roadmap §8.0](roadmap.md#80-process-rules-apply-to-every-pr), [ADR-0011](adr/0011-procedural-merge-gating.md)):

1. **One path to production.** Deploy only with `npm run deploy:prod`, from a frozen `cdk synth`, after a `cdk diff` saved and attached to the PR. Never use `--hotswap` or `--express`. The script and its preflight arrive with roadmap PR-02; until then, follow [the interim path](#until-pr-02-merges).
2. **The preflight refuses** a diff that:
   - replaces or deletes a protected logical ID: `Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox` or the SES identity, and in `Openfatture-prod-SdiTest` the retained `InboxKey`, `Inbox` and `IngressLogs`;
   - changes the frozen `Artifacts` bucket (the SdI TEST trust store) or its policy once it is deployed, tags aside (roadmap PR-11, [ADR-0021](adr/0021-storage-classes-and-retention.md)); a stack that was never deployed creates it;
   - gives a protected bucket a policy, an access point or notifications from outside its own construct, in any stack, or gives it an Object Lock default retention rule;
   - removes a stack export that another stack still imports;
   - changes the custom-domain context (the three domain values), including the `Workspace` upload origin;
   - creates a cross-stack dependency cycle.
3. **Agents may deploy** a diff that touches only the App stack and web assets, after the preflight passes and the reviewer approves the saved diff. Only for these App-only diffs may the script answer CloudFormation's security-broadening prompt itself, and never for one that rule 4 reserves to the owner. For every other diff a human answers the prompt after owner approval.
4. **The owner approves the saved diff** before:
   - any change to the Data, Identity or SdiTest stacks;
   - any Route 53 record and any Cognito setting;
   - any change to the sign-up gate;
   - any App diff that CDK flags as security-broadening and that touches a fiscal-credential resource: the `openfatture/<stage>/aruba/<env>/*` secrets (Aruba Premium credentials and callback key), `openfatture/<stage>/session-cookie-key`, their resource policies, and grants on `DataKey` or `FiscalArchive`. The preflight enforces the grants part (rule `protected-data-grant`, roadmap PR-11), which also covers `Artifacts`, the `ConsentIpKey` secret (PR-24) and any S3, KMS or Secrets Manager grant on every bucket, key or secret: an App PR that adds such a grant needs the owner even when its roadmap entry says agent-deployable;
   - any change that can expose a secret, in any stack, whether or not CDK flags it as broadening (roadmap PR-19; the preflight enforces it): a Secrets Manager resource added, changed or removed, or a new dynamic reference to a secret (`{{resolve:secretsmanager:…}}`, `{{resolve:ssm-secure:…}}`), rule `fiscal-credential`; a function that newly runs as a role allowed to read secrets, rule `fiscal-credential`; any new grant of a Secrets Manager action, rule `iam-privileged`;
   - for the fatturapa worker (rule `isolated-role`, roadmap PR-20, SEC-12; it parses untrusted files and holds no data access): any grant on its role beyond its own logs and X-Ray; any Lambda action on it, or on `*`, other than the API role's `lambda:InvokeFunction` on the worker itself; any resource-based permission, alias, version, URL, event source mapping or invoke config on it, and any Lambda permission whose principal may be its role; the worker running as another role, with a property beyond its own (a fixed name, a VPC, a file system, a layer, a dead-letter queue), a code loader (`NODE_OPTIONS`, `AWS_LAMBDA_EXEC_WRAPPER`) or a dynamic reference; a property of its role beyond its own (a fixed name, a path, a permissions boundary); another function on its role, or the API calling another function as the worker; the worker or its role renamed, removed, retyped or made conditional; a nested stack, a SAM or macro resource, a template transform or `Fn::Transform` in App; any policy document or statement built from intrinsics; and any policy, role or function value the rule cannot resolve (a template parameter, an attribute of another kind of resource, an intrinsic other than `Ref`, `Fn::GetAtt` or a literal `Fn::Sub`/`Fn::Join`). Another stack's export counts as resolved: App imports only from Data and Identity, whose changes need the owner anyway. The rule guards against mistakes in reviewed CDK code; review guards against a deliberately misleading template;
   - every change to `arubaEnabled` or to a live-transport endpoint or configuration, including re-enabling after a disable, not only the first enablement.
5. **Stateful changes deploy alone.** A PR that adds a DynamoDB global secondary index deploys by itself (`--stacks Data`, with nothing else of the table or its stack: rule `gsi-alone`), merges only when the owner can deploy it at once, and the next Data-stack deploy, like any deploy that grants a role an index, waits until every index is `ACTIVE` (`indexes-active`): `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts <index>` waits for it read-only and runs a smoke query, and the App part deploys after it (roadmap PR-18, [infra/README.md](../infra/README.md#ledger-table)). A TTL change deploys with no other resource change of its stack, outputs and a new stream with only its view type on the same table aside, nor with a change to the template's Conditions, Mappings, Parameters or Transform, nor in a template with a Transform or an `Fn::Transform` (a macro reruns on every update), and TTL and stream view settings must be literal values (rule `ttl-alone`, roadmap PR-14): DynamoDB takes one TTL change per table per hour, so a failed update could not roll it back. Deploys run only from `origin/main`, so every pending Data change (today PR-11's buckets) is deployed before a PR that changes a TTL merges, and no other Data change (a dependency bump that changes the Data synth included) merges until that TTL change is deployed. Data-stack deploys are serial, in the order PR-05 → PR-11 → PR-14 → PR-18 → PR-26 → PR-51.
6. **Retained resources never change identity.** Construct IDs of stateful resources, DynamoDB key schemas and immutable Cognito attributes of an existing pool are never changed. A different design means a new resource, as with the `UsersV2` pool ([ADR-0004](adr/0004-identity-stack-and-cognito-pool-v2.md)), and the preflight refuses any replacement.
7. **The SdI TEST trust pins** change only through the reviewed, owner-approved rotation deploy (OPS-C, roadmap PR-06, [ADR-0009](adr/0009-sdi-test-stack-and-desired-count.md)).

Rule 2's SdiTest identifiers and the fiscal-credential and live-transport items of rule 4 were added in the PR-01 review; they tighten roadmap §8.0 and are recorded there.

No fiscal transmission is part of any deploy. Live transports stay disabled by default and need explicit per-company configuration.

### Until PR-02 merges

`npm run deploy:prod` does not exist yet. Until it does:

- **Never run `npm run infra:deploy`, `npm run deploy` or `cdk deploy '*'` against production.** They re-synthesize the app and deploy `Openfatture-prod-Data` and `Openfatture-prod-App` together, which skips the owner gate on the Data stack. If the `sdiOperatorTenantId` and `sdiReadinessFile` context pair is missing, they also silently remove the operator readiness values from the live API Lambda.
- Use the frozen-assembly path of the [SdI TEST gateway runbook](../infra/SDI-TEST-GATEWAY.md):
  1. synthesize the **complete** production context (`stage=prod`, `publicDemo=true`, `multiTenant=true`, the three domain values, the `sdiOperatorTenantId`/`sdiReadinessFile` pair and, when the SdiTest stack is in scope, its `sdi*` context) into a new directory: `npx cdk synth '*' --strict <context> --output <frozen-dir>`;
  2. run `npx cdk diff '*' --app <frozen-dir> --no-change-set`, save the output and attach it to the PR;
  3. for an App-only diff (rule 3), deploy that stack alone from the same directory: `npx cdk deploy Openfatture-prod-App --app <frozen-dir> --exclusively`. Any other stack waits for owner approval of the saved diff (rule 4), then deploys from the same directory, one stack at a time and with `--exclusively`.

## First administrator

Public self-registration is disabled. An administrator email and verified company details are still required for the first invitation and tenant provisioning. Use the [access runbook](../infra/README.md#provision-access) and [API provisioning instructions](../apps/api/README.md). Do not invent fiscal company information or treat a Cognito account alone as company membership.

## Registered domain: openfatture.com

**openfatture.com is registered in the DLT AWS account.** Route 53 Domains completed registration operation `9a4769e4-32d2-4de4-b73f-eed9de188c62` on 12 November 2026 for one year at **USD 16**. The domain expires on **12 November 2027**; automatic renewal and registrar contact privacy are enabled. The legal registrant is DLT Viaggi S.r.l. No private address, phone number or registrar contact details are stored in this repository.

**Registrant email verification is complete, and the domain is `ACTIVE`.** A read-only check on 30 November 2026 found the Route 53 Domains status `ACTIVE` (the earlier `clientHold` is gone) and the registry status `ok`. The registration record was last updated at **23:50:54 UTC on 29 November 2026**, when the verification completed. The domain resolves through the Route 53 name servers and `https://openfatture.com/` returns HTTP 200.

The automatically created public hosted zone is `Z0205029353SA9C8BO1GN`. Its ACM DNS-validation CNAME is published; retain it for certificate validation and renewal. Do not create a duplicate hosted zone.

ACM issued the `openfatture.com` certificate in **us-east-1**, valid through **29 May 2027**:

`arn:aws:acm:us-east-1:509581811464:certificate/1cd10045-fa13-4a9e-8cc9-18e8b0db43c4`

The reviewed custom-domain CloudFormation update completed at **15:41:45 UTC on 12 November 2026**. CloudFront reports `Deployed`, uses the issued certificate and `TLSv1.2_2021` minimum policy, and serves the apex through Route 53 A/AAAA aliases. The generated web configuration, Cognito callback/logout origins and API CORS use the canonical domain. The retained data stack had no changes.

The previous hostname, `https://d2kr49d1pw02a7.cloudfront.net`, now redirects to `https://openfatture.com` before the app loads. Live checks verified preservation of the callback path and encoded/repeated query parameters, so PKCE sign-in starts and returns on the same canonical origin.

A subsequent focused update completed at **15:46:03 UTC** to allow unauthenticated browser preflight on `OPTIONS /api/{proxy+}`. The existing `ANY /api/{proxy+}` business route retains JWT authentication and the `openid` access-token scope. The reviewed diff added only the OPTIONS route and its API Gateway-to-Lambda invocation permission; it changed no existing resource, data, role, Cognito setting, DNS record, frontend asset or certificate.

Live Chromium checks on the canonical domain passed: home, `/demo`, `/login`, both company guides, the SdI checklist, synthetic draft XML download, reset/exit and mobile sign-in. The browser demo made **zero production API calls** and reported no JavaScript errors. Cognito's login request uses `https://openfatture.com/auth/callback`. Allowed-origin preflight returns **204** with authorization, company and idempotency headers allowed; an untrusted origin receives no permissive allow-origin response. Anonymous GET and POST business requests still return **401**, and API health returns **200**. No production user login, tenant mutation or fiscal transmission was performed.

`stage=prod`, `publicDemo=true` and all three domain context values are recorded in [`infra/deploy/prod.context.json`](../infra/deploy/prod.context.json); subsequent deployments go only through `npm run deploy:prod` (see the [deploy profile](../infra/README.md#production-deploy-profile-and-preflight)). Domain registration, its contact verification and the application deployment are separate operations.

The requested `openfatture.it` is already registered. The operator selected `openfatture.com` after AWS quoted standard registration and annual renewal prices of USD 16 each. Route 53 DNS normally adds USD 0.50/month for a public hosted zone; other service usage and applicable taxes are separate.

Sources: [AWS registration behavior](https://docs.aws.amazon.com/Route53/latest/APIReference/API_domains_RegisterDomain.html), [Route 53 pricing](https://aws.amazon.com/route53/pricing/), and the live Route 53 Domains registration/price results retrieved on 12 November 2026.

## Isolated SdI TEST receiver

`Openfatture-prod-SdiTest` reached `CREATE_COMPLETE` at **17:17:51 UTC on 12 November 2026**. The stack name uses the deployed application's stage; the fiscal environment remains **TEST only**. The reviewed deployment added its own VPC, ALB, Fargate receiver, encrypted inbox and logs without changing the existing data or application stacks.

| Accreditation field, TEST environment | EPR |
| --- | --- |
| Reception | `https://sdi.openfatture.com/test/RicezioneFatture` |
| Transmission notifications | `https://sdi.openfatture.com/test/TrasmissioneFatture` |

Enter the service addresses without `?wsdl`. Transmission is the callback receiver for notifications, not the remote invoice-upload service. Production paths are disabled and match the ALB's fixed 403 default. That routing configuration was verified; a live HTTP production-path probe with an authorized SdI peer has not been performed.

The supplied operator certificates match their distinct original keys, and identities, TLS purposes, validity and supplied CA chains passed 35 offline checks. The server identity is imported into ACM in Milan. The incoming listener trusts only the supplied TEST CA and the receiver requires the exact reviewed SdI TEST leaf fingerprint. The operator client identity is not loaded into any deployed service: only the operator's TEST sender (`npm run sdi:test-send`, a workstation command that is in no image or bundle) uses it, and no deployed stack sends invoices. Private keys and issued certificate files remain outside Git and container assets.

Live checks verified the server's chain and hostname using its supplied issuer, one healthy Fargate task and matching deployed image digest, listener mTLS VERIFY with expiry enforcement, only exact TEST POST routes, and task ingress limited to the ALB security group. Anonymous connections and the operator's own client certificate were rejected before HTTP. The isolated inbox contained zero objects. No real SdI-authenticated handshake, success acknowledgement or storage delivery has been observed; prescribed portal interoperability tests remain outstanding. No CRL is installed, so these checks do not establish revocation status.

A separate, short-lived ECS diagnostic used the same deployed image and task IAM role to write one tiny synthetic JSON marker under `test/dlt-viaggi/diagnostics/`. The SSE-KMS conditional PUT returned 200; repeating it returned 412 `PreconditionFailed`. This confirms actual storage permissions and duplicate protection. It did not exercise the SOAP receiver or use an SdI identity, and the marker is not a received invoice.

The incoming SdI TEST peer certificate expires **5 December 2026 at 10:24:02 UTC**. Obtain its replacement through the official accreditation material, verify it and deliberately rotate the pin before expiry. The server/client identities expire in November 2029; imported ACM certificates do not renew automatically. The unused remote production-server certificate in the supplied kit was expired and excluded from this TEST deployment.

The gateway's immutable deployed image digest is `sha256:67cb36a76d4f0a57a33b416cee6323d90648a34af443dcea777f66223f274c28`. Its baseline estimate is approximately **USD 45.41/month**, plus usage, KMS, logs and storage. See the [gateway runbook](../infra/SDI-TEST-GATEWAY.md) for trust rotation, retained resources, deployment context and cost sources. The receiver stores quarantined test material; it does not update company invoices, transmit documents, complete accreditation or provide compliant preservation.

The follow-up **application update completed at 17:28:30 UTC** from a separately reviewed frozen assembly. Its diff changed only the API code, paired public operator-readiness environment values, and web/documentation assets. The data stack had no differences; the healthy gateway was not redeployed. Its Docker runtime inputs still match the deployed image; build-context exclusions were subsequently tightened to omit nested local demo data and virtual environments.

Live checks passed for the canonical landing, isolated demo, draft XML download, reset/exit, mobile sign-in and actual Cognito redirect, with zero demo API calls and zero JavaScript errors. Anonymous business reads/writes return 401, permitted CORS preflight returns 204 and health returns 200. All three published guides match the reviewed local bytes. The API runs with Cognito and TEST metadata reporting server installed, endpoints deployed, interoperability not performed and production disabled. The public configuration contains no operator certificate metadata. Operator details remain restricted to an administrator with stored membership in the configured `dlt-viaggi` tenant; this deployment did not create an account or membership.
