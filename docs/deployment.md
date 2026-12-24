# Production deployment

## Release status and verification

The application runs in the DLT AWS account in Milan (`eu-south-1`). The [release procedure](#production-release-steps) separates a Git push, a merge to `main` and a production rollout. A branch, a green local test or an offline synthesis alone establishes no deployed revision.

### SdICoop and the production alarm inbox on 19 December 2026

| Change | Merged revision | CloudFormation completion in UTC |
| --- | --- | --- |
| [Direct SdICoop channel](https://github.com/mlenarciak/openfatture/pull/54) | `7097c22` | SdiTest on 18 December at 20:02:15, App on 19 December at 00:42:42 |
| [Dated FatturaPA and SdI rules](https://github.com/mlenarciak/openfatture/pull/55) | `0cf79cd` | App at 00:54:52 |
| [Production SNS receiver](https://github.com/mlenarciak/openfatture/pull/56) | `21454ce` | App at 01:20:05 |

After the third update, both production receiver targets and the isolated TEST target were healthy. The client completed a verified TLS handshake, the signature worker rejected unsigned input and the receipt worker handled an empty event. No company was activated and no invoice was sent. The [channel guide](https://openfatture.com/docs/en/api/sdicoop/) covers company activation, recipient codes and the 11 January 2027 changeover. The live API contract and both language editions matched the release. All ten App function packages and 841 website objects passed comparison.

The [operator inbox](../infra/README.md#alarms-and-expiry-monitor) received a CloudWatch state change and one synthetic SNS notification. Only the matching test was acknowledged. The 29 App and two Identity alarms all had alarm and recovery actions on the same topic. The delivery failure queue was empty. The daily monitor confirmed the inbox and separately reported a missing email confirmation and inactive cost allocation tags. No email was sent and no billing settings changed.

### Teams and developer access on 16 December 2026

[Company membership](https://github.com/mlenarciak/openfatture/pull/45), [scoped keys](https://github.com/mlenarciak/openfatture/pull/46), [Studio](https://github.com/mlenarciak/openfatture/pull/47) and [Developers](https://github.com/mlenarciak/openfatture/pull/48) shipped together at [`dfe84ad`](https://github.com/mlenarciak/openfatture/commit/dfe84ad3075a1707613e413a84cf21a791e2ad3a). CloudFormation updated `Openfatture-prod-App` from 03:24:26 to 03:25:14 UTC. The reviewed diff, merged plan and final recheck had SHA-256 `7343e81842976b540e8ce039fe568f6b262844a9bf33bed543eefc804c4b4f19`.

- All four changed Lambda packages matched their deployed hashes. The App update covered those functions, two site assets and the API's restricted permission to submit team email. Data, Identity and SdI Test retained their prior update times.
- All 51 public web files and 767 docs files checked through CloudFront matched the build. Anonymous calls to `/v1/me`, `/v1/me/invitations` and `/v1/api_keys` returned 401. The [team guide](https://openfatture.com/docs/en/guides/team-e-studio/) and [key guide](https://openfatture.com/docs/en/api/keys/) explain the access boundaries.
- The [team](../tests/browser/teams.spec.ts) and [key](../tests/browser/developers.spec.ts) workflows use local identities and test data. Release checks used the deployed UI with local account requests, plus the packaged API against DynamoDB Local and simulated UserInfo and SESv2 endpoints. They created no production accounts or credentials and sent no email or fiscal documents.
- The existing OpsErrors alarm and the CostForecast alarm with insufficient data kept their prior states. See the [release record](https://github.com/mlenarciak/openfatture/pull/48) for details.

### RF19 release on 16 December 2026

[PR #43](https://github.com/mlenarciak/openfatture/pull/43) merged as [`fa10fd8`](https://github.com/mlenarciak/openfatture/commit/fa10fd8a885e954aaa61bb4d18db458f7ce8d1d7) at 00:19:11 UTC. CloudFormation updated `Openfatture-prod-App` from 00:21:26 to 00:22:11 UTC and reported `UPDATE_COMPLETE`. The branch, the merged commit and the final preflight had the same diff SHA-256 `c05d7b5150740a3c7749ce669f5ed5781fbcf8203f640aafa6002c5d6002dc1f`. Data, Identity and SdI Test retained their prior update times.

- The API and provider worker package hashes matched the deployed functions. The gateway now explains how to check the outcome of an interrupted write. The [sandbox catalogue](https://api.openfatture.com/v1/meta/sandbox) returned 200 with 69 rejection codes. Anonymous `GET /v1/me` returned 401.
- All 38 web files and 691 docs files checked through CloudFront matched the frozen build, including the [RF19 guide](https://openfatture.com/docs/it/guides/forfettario/), [API quickstart](https://openfatture.com/docs/en/api/quickstart/) and [OpenAPI document](https://openfatture.com/docs/openapi.v1.yaml). The app configuration and redirects were checked separately.
- Live browser checks exercised the calculator, login and invitation screens, public demo, search and API filters. Opening and reloading the demo triggered a blocked Zod code-generation probe. The [browser regression](../tests/browser/web-csp.spec.ts) checks both workspaces under the production script policy. The [download tests](../tests/browser/docs.spec.ts) check the saved filenames and bytes.
- The [RF19 workflow checks](validation-rf19.md) used synthetic data. No production signup, signed-in company change or fiscal transmission was performed.

For later releases, check the merged PR's deployment record and verify the current endpoints. Each observation here refers to its stated revision.

### Previous baseline

**Read-only check on 15 December 2026.** GitHub `main` pointed to [PR #42 at `b72a248`](https://github.com/mlenarciak/openfatture/commit/b72a24874bc6d9c613e5653221d5dc81c301ff5c). The release log associates that change with the 8 December App rollout. CloudFormation had no Git revision tag on the App stack, so the timestamp alone cannot establish the exact commit.

| Evidence | Observed result |
| --- | --- |
| `Openfatture-prod-App` | `UPDATE_COMPLETE`, last updated 8 December 2026 at 08:31:46 UTC |
| Public site | `GET /` returned 200, last modified 8 December at 08:31:58 UTC |
| Public API | `GET /v1/meta/rules` returned 200. `GET /v1/meta/sandbox` returned 404. |
| New guides | `GET /docs/it/guides/forfettario/` and `GET /docs/en/api/quickstart/` both returned 404. |
| Separate `Openfatture-prod-SdiTest` stack | `UPDATE_COMPLETE`, last updated 8 December 2026 at 01:11:22 UTC |

At this check the new RF19 changes were local. The [validation record](validation.md) describes the scope of the tests. No production writes, sign-ins, deployments or SdI transmissions were part of the check. For later releases, recheck the deployed content and stack timestamps.

The original SdI TEST peer certificate expired on 5 December 2026. The [gateway runbook](../infra/SDI-TEST-GATEWAY.md#the-peer-pin-list) records the replacement in the production profile and its December 2029 expiry. A stack status cannot confirm a successful exchange with the accredited channel.

## Initial deployment record

The original deployment took place on **12 November 2026** using profile `dlt`. The following inventory and rollout notes capture the November configuration. See the [roadmap](roadmap.md) ([sintesi in italiano](roadmap.it.md)) for the release plan.

| Component | November 2026 snapshot |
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

Local validation passed the unit, API, domain and infrastructure tests, the Chromium workflows and accessibility checks, and seven offline SdI contract tests with pinned lxml; the historical counts are under [November validation and CI status](#november-validation-and-ci-status). The full scope and remaining limits are recorded in [validation.md](validation.md). SdI/provider transmission, receipt handling, qualified signing and compliant preservation remain outside this release; see the public testing checklist.

## November validation and CI status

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

1. **One path to production.** Deploy only with `npm run deploy:prod`, from a frozen `cdk synth`, after a `cdk diff` saved and attached to the PR. Never use `--hotswap` or `--express`. Use the [production profile and preflight](../infra/README.md#production-deploy-profile-and-preflight).
2. **The preflight refuses** a diff that:
   - replaces or deletes a protected logical ID: `Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `WebhookSigningKey`, `WebhookDeliveries`, `WebhookDeliveriesDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox` or the SES identity, and in `Openfatture-prod-SdiTest` the retained `InboxKey`, `Inbox` and `IngressLogs`;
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
   - any App diff that CDK flags as security-broadening and that touches a fiscal-credential resource: the `openfatture/<stage>/aruba/<env>/*` secrets (Aruba Premium credentials and callback key), `openfatture/<stage>/session-cookie-key`, their resource policies, and grants on `DataKey`, `WebhookSigningKey` or `FiscalArchive`. The preflight enforces the grants part (rule `protected-data-grant`, roadmap PR-11), which also covers `Artifacts`, the `ConsentIpKey` secret (PR-24) and any S3, KMS or Secrets Manager grant on every bucket, key or secret: an App PR that adds such a grant needs the owner even when its roadmap entry says agent-deployable;
   - any change that can expose a secret, in any stack, whether or not CDK flags it as broadening (roadmap PR-19; the preflight enforces it): a Secrets Manager resource added, changed or removed, or a new dynamic reference to a secret (`{{resolve:secretsmanager:…}}`, `{{resolve:ssm-secure:…}}`), rule `fiscal-credential`; a function that newly runs as a role allowed to read secrets, rule `fiscal-credential`; any new grant of a Secrets Manager action, rule `iam-privileged`;
   - for the fatturapa worker (rule `isolated-role`, roadmap PR-20, SEC-12; it parses untrusted files and holds no data access): any grant on its role beyond its own logs and X-Ray; any Lambda action on it, or on `*`, other than the API role's `lambda:InvokeFunction` on the worker itself; any resource-based permission, alias, version, URL, event source mapping or invoke config on it, and any Lambda permission whose principal may be its role; the worker running as another role, with a property beyond its own (a fixed name, a VPC, a file system, a layer, a dead-letter queue), a code loader (`NODE_OPTIONS`, `AWS_LAMBDA_EXEC_WRAPPER`) or a dynamic reference; a property of its role beyond its own (a fixed name, a path, a permissions boundary); another function on its role, or the API calling another function as the worker; the worker or its role renamed, removed, retyped or made conditional; a nested stack, a SAM or macro resource, a template transform or `Fn::Transform` in App; any policy document or statement built from intrinsics; and any policy, role or function value the rule cannot resolve (a template parameter, an attribute of another kind of resource, an intrinsic other than `Ref`, `Fn::GetAtt` or a literal `Fn::Sub`/`Fn::Join`). Another stack's export counts as resolved: App imports only from Data and Identity, whose changes need the owner anyway. The rule guards against mistakes in reviewed CDK code; review guards against a deliberately misleading template;
   - every change to `arubaEnabled` or to a live-transport endpoint or configuration, including re-enabling after a disable, not only the first enablement.
5. **Stateful changes deploy alone.** A PR that adds a DynamoDB global secondary index deploys by itself (`--stacks Data`, with nothing else of the table or its stack: rule `gsi-alone`), merges only when the owner can deploy it at once, and the next Data-stack deploy, like any deploy that grants a role an index, waits until every index is `ACTIVE` (`indexes-active`): `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts <index>` waits for it read-only and runs a smoke query, and the App part deploys after it (roadmap PR-18, [infra/README.md](../infra/README.md#ledger-table)). A TTL change deploys with no other resource change of its stack, outputs and a new stream with only its view type on the same table aside, nor with a change to the template's Conditions, Mappings, Parameters or Transform, nor in a template with a Transform or an `Fn::Transform` (a macro reruns on every update), and TTL and stream view settings must be literal values (rule `ttl-alone`, roadmap PR-14): DynamoDB takes one TTL change per table per hour, so a failed update could not roll it back. Deploys run only from `origin/main`, so every pending Data change (today PR-11's buckets) is deployed before a PR that changes a TTL merges, and no other Data change (a dependency bump that changes the Data synth included) merges until that TTL change is deployed. Data-stack deploys are serial, in the order PR-05 → PR-11 → PR-14 → PR-18 → PR-26 → PR-51.
6. **Retained resources never change identity.** Construct IDs of stateful resources, DynamoDB key schemas and immutable Cognito attributes of an existing pool are never changed. A different design means a new resource, as with the `UsersV2` pool ([ADR-0004](adr/0004-identity-stack-and-cognito-pool-v2.md)), and the preflight refuses any replacement.
7. **The SdI TEST trust pins** change only through the reviewed, owner-approved rotation deploy (OPS-C, roadmap PR-06, [ADR-0009](adr/0009-sdi-test-stack-and-desired-count.md)).

Rule 2's SdiTest identifiers and the fiscal-credential and live-transport items of rule 4 were added in the PR-01 review; they tighten roadmap §8.0 and are recorded there.

No fiscal transmission is part of any deploy. Live transports stay disabled by default and need explicit per-company configuration.

### Production release steps

Keep the deploy checkout and assembly directory in the same relative layout as the last successful release. esbuild records relative source paths in Lambda source maps. Changing the layout can change a dependency's asset hash even when its JavaScript is identical. If the plan flags `dependency-pending`, compare both templates and assets and resolve the difference before proceeding. When using a custom `--out`, pass the merged plan's directory explicitly to the deploy command too.

1. Use the [production runbook](../infra/README.md#production-deploy-profile-and-preflight) to plan from the complete profile in a clean checkout. Attach the saved diff to the PR. Check the stack list and the preflight classification.
2. Follow the review and owner boundaries above. After merge, check out the updated `origin/main` and plan again. Compare the saved diff hash. A changed diff needs its own review.
3. Deploy the reviewed frozen assembly using `npm run deploy:prod` and the approval appropriate to that plan. Direct CDK deployment and the development commands skip these checks.
4. Record the commit, diff hash, stacks and UTC times. Verify the public home page, sign-in entry, API metadata, new guide and reference pages. Compare the published `/docs/openapi.v1.yaml` against the reviewed file. Use synthetic data for any separately authorized authenticated smoke test.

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

Enter the service addresses without `?wsdl`. Transmission receives callbacks. The original November deployment exposed only TEST endpoints. For the shared listener, separate production routes, sender setup and receipt queue verification see the [production runbook](../infra/SDI-PRODUCTION.md).

The supplied operator certificates match their distinct original keys, and identities, TLS purposes, validity and supplied CA chains passed 35 offline checks. The server identity is imported into ACM in Milan. The incoming listener trusts only the supplied TEST CA and the receiver requires the exact reviewed SdI TEST leaf fingerprint. The operator client identity is not loaded into any deployed service: only the operator's TEST sender (`npm run sdi:test-send`, a workstation command that is in no image or bundle) uses it, and no deployed stack sends invoices. Private keys and issued certificate files remain outside Git and container assets.

Live checks verified the server's chain and hostname using its supplied issuer, one healthy Fargate task and matching deployed image digest, listener mTLS VERIFY with expiry enforcement, only exact TEST POST routes, and task ingress limited to the ALB security group. Anonymous connections and the operator's own client certificate were rejected before HTTP. The isolated inbox contained zero objects. No real SdI-authenticated handshake, success acknowledgement or storage delivery has been observed; prescribed portal interoperability tests remain outstanding. No CRL is installed, so these checks do not establish revocation status.

A separate, short-lived ECS diagnostic used the same deployed image and task IAM role to write one tiny synthetic JSON marker under `test/dlt-viaggi/diagnostics/`. The SSE-KMS conditional PUT returned 200; repeating it returned 412 `PreconditionFailed`. This confirms actual storage permissions and duplicate protection. It did not exercise the SOAP receiver or use an SdI identity, and the marker is not a received invoice.

The original incoming SdI TEST peer certificate expired on **5 December 2026 at 10:24:02 UTC**. Refer to the [current pin and rotation procedure](../infra/SDI-TEST-GATEWAY.md#the-peer-pin-list) for its replacement. The server/client identities expire in November 2029; imported ACM certificates do not renew automatically. The unused remote production-server certificate in the supplied kit was expired and excluded from this TEST deployment.

The gateway's immutable deployed image digest is `sha256:67cb36a76d4f0a57a33b416cee6323d90648a34af443dcea777f66223f274c28`. Its baseline estimate is approximately **USD 45.41/month**, plus usage, KMS, logs and storage. See the [gateway runbook](../infra/SDI-TEST-GATEWAY.md) for trust rotation, retained resources, deployment context and cost sources. The receiver stores quarantined test material; it does not update company invoices, transmit documents, complete accreditation or provide compliant preservation.

The follow-up **application update completed at 17:28:30 UTC** from a separately reviewed frozen assembly. Its diff changed only the API code, paired public operator-readiness environment values, and web/documentation assets. The data stack had no differences; the healthy gateway was not redeployed. Its Docker runtime inputs still match the deployed image; build-context exclusions were subsequently tightened to omit nested local demo data and virtual environments.

Live checks passed for the canonical landing, isolated demo, draft XML download, reset/exit, mobile sign-in and actual Cognito redirect, with zero demo API calls and zero JavaScript errors. Anonymous business reads/writes return 401, permitted CORS preflight returns 204 and health returns 200. All three published guides match the reviewed local bytes. The API runs with Cognito and TEST metadata reporting server installed, endpoints deployed, interoperability not performed and production disabled. The public configuration contains no operator certificate metadata. Operator details remain restricted to an administrator with stored membership in the configured `dlt-viaggi` tenant; this deployment did not create an account or membership.
