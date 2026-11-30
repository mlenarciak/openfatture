# AWS deployment

The default target is the DLT account through profile `dlt`, Region `eu-south-1` (Milan). This creates an isolated application. It does not modify the existing DLT VPC, MySQL RDS, frontends, or the Robytour account.

Two stacks separate retained company records and identities from application code. DynamoDB has point-in-time recovery and deletion protection. S3 artifacts are private, encrypted with a rotating KMS key and versioned. SQS and a dead-letter queue are reserved for a future accredited transport adapter; this release does not consume them or claim successful SdI delivery. API mutations persist to DynamoDB with optimistic concurrency; the current bounded per-company document is a starter storage model, not a high-volume ledger.

An optional, separate [SdI TEST gateway](SDI-TEST-GATEWAY.md) uses ALB mTLS VERIFY and Fargate to receive full-size test SOAP messages into an isolated inbox. It defaults off, requires reviewed certificate/CA/peer-pin context, creates always-on billable resources, and keeps production transport disabled. Public operator readiness metadata is a separate paired context documented in that runbook.

CloudFront serves the Vite SPA from a private S3 origin with origin access control and rewrites extensionless routes to `index.html`. A generated `/config.json` points to the protected API and Cognito login. API Gateway requires an access token scope; the API independently verifies tokens and checks stored company membership. Cognito uses authorization code with PKCE, no client secret, admin-created users, short access tokens, revocation and refresh-token rotation. The browser keeps short-lived access tokens in session storage for the current tab and discards refresh tokens; sign out clears the stored token. Optional TOTP MFA can be enabled by administrators.

## Build and review

Run these from the repository root:

```sh
npm ci
npm run typecheck
npm test
npm run build
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:synth -- -c stage=dev
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:diff -- -c stage=dev
```

The initial review found no `CDKToolkit` stack in Milan. The account was subsequently bootstrapped and the production application deployed on 12 November 2026; see the [deployment record](../docs/deployment.md). For a new account/Region, review bootstrap permissions and the diff first. Bootstrapping and deploying create billable resources:

```sh
cd infra
AWS_PROFILE=dlt npx cdk bootstrap aws://509581811464/eu-south-1 --termination-protection
AWS_PROFILE=dlt npm run diff -- -c stage=dev
AWS_PROFILE=dlt npm run deploy -- -c stage=dev
```

Use `-c stage=prod` for separate production stacks; the production data stack enables termination protection. Data resources are retained in both environments. Avoid renaming or moving resource construct IDs after the first deployment. The deploy writes ignored `infra/cdk-outputs.json` with the application URL, API URL, Cognito identifiers and table name. Web assets and generated configuration deploy together; no manual frontend rebuild with production identifiers is needed.

## Provision access

The public product entry is `/`, the invited company sign-in entry is `/login`, and the optional anonymous browser demo is `/demo`. Set `-c publicDemo=true` consistently for synthesis, diff and deployment to expose **Prova la demo**. This flag defaults to `false`, accepts only strict booleans, and is independent of `multiTenant`. It configures only browser behavior: generated runtime authentication remains `cognito`, API routes still require JWTs, and no demonstration data is inserted in DynamoDB. Demo documents, payments and clients live in tab-local `sessionStorage`; reset/exit controls are available throughout the demo. The local development API's `AUTH_MODE=demo` remains prohibited in Lambda/production.

The public OpenFatture deployment at `openfatture.com` keeps its complete context (stage, demo and tenant flags, the domain trio, the SdI TEST gateway and operator metadata) in [`infra/deploy/prod.context.json`](deploy/prod.context.json) and deploys **only** through `npm run deploy:prod`; see [Production deploy profile and preflight](#production-deploy-profile-and-preflight). Do not deploy production with hand-typed `-c` flags: omitting one silently reverts the aliases, CORS origins, Cognito callbacks or operator metadata.

The pool disables public self-registration. Replace `USER_POOL_ID` with the deployment output and the example address with an independently verified operator address. Explicitly select email delivery because the [CLI defaults to SMS](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-create-user.html). Set `email_verified=true` only after verifying ownership of that address:

```sh
aws cognito-idp admin-create-user --profile dlt --region eu-south-1 \
  --user-pool-id USER_POOL_ID --username admin@example.com \
  --desired-delivery-mediums EMAIL \
  --user-attributes Name=email,Value=admin@example.com Name=email_verified,Value=true
aws cognito-idp admin-get-user --profile dlt --region eu-south-1 \
  --user-pool-id USER_POOL_ID --username admin@example.com \
  --query 'UserAttributes[?Name==`sub`].Value | [0]' --output text
```

Cognito sends a temporary password; the operator chooses a permanent password at first login. Use the returned `sub` and the API provisioning command documented in [apps/api/README.md](../apps/api/README.md) to create a company and grant membership. Do not use browser-supplied tenant claims as membership evidence.

The inspected Roles Anywhere identity is constrained by source IP. Run deployment from an authorized workstation, or establish a separate narrowly scoped GitHub OIDC deployment role. Do not copy this host's certificate or configure static AWS access keys in CI. This repository's CI validates and synthesizes offline; it does not deploy.

## Production deploy profile and preflight

Production changes go through one command, `npm run deploy:prod` (`scripts/deploy-prod.ts`), in two steps: a **plan**, which only reads AWS, and a **deploy** of exactly the reviewed plan. There is no `--hotswap`, `--express` or pass-through of extra CDK flags.

**The profile.** [`infra/deploy/prod.context.json`](deploy/prod.context.json) holds the account, Region, expected stacks and the non-secret context, copied from the deployment records. The loader (`infra/src/deploy-profile.ts`) rejects unknown keys, booleans that are not booleans, an incomplete domain trio, SdI context the gateway parser refuses, and any value that looks like an e-mail address or key material. Private values are never committed; `environmentContext` names the variable that supplies them, and they are replaced by `<VARIABLE>` in the saved diff:

| Variable | Context key | Required |
| --- | --- | --- |
| `OPENFATTURE_SDI_READINESS_FILE` | `sdiReadinessFile` (absolute path to the public readiness JSON) | yes |
| `OPENFATTURE_ALARM_EMAIL` | `alarmEmail` (read by the alarms topic from PR-04) | no |

A new context key is added to the profile, to the allowlist in `infra/src/deploy-profile.ts` and, when it is owner-gated (`signupGate`, `arubaEnabled`), recorded by the stack that consumes it with `stack.templateOptions.metadata = { 'OpenFatture::GatedContext': { key: value } }` so the preflight sees its change. The preflight blocks a gated key that no template records.

**1. Plan** (read-only; credentials for the profile's account, checked with `sts get-caller-identity`):

```sh
npm run baseline
AWS_PROFILE=dlt OPENFATTURE_SDI_READINESS_FILE=/absolute/private/path/operator-readiness.json npm run deploy:prod
# or only some stacks: npm run deploy:prod -- plan --stacks App
```

It refuses a dirty working tree, builds, synthesizes `infra/cdk.out.prod` with `cdk synth --strict`, saves each deployed template (`cloudformation get-template`) under `deployed/`, writes the per-stack `cdk diff` against those templates to `diff.txt`, runs the preflight and records the commit, the profile digest, the assembly digest and the diff sha256 in `preflight.json`. Attach `diff.txt` and the printed summary to the PR. The other read-only calls are `describe-stacks`, `list-imports`, and, for the gates, `describe-stack-resource`, `dynamodb describe-table` and `sesv2 get-email-identity`. No call reads a secret.

**2. Preflight classes** (`scripts/deploy/preflight.ts`; the protected list is `infra/src/protected.ts`):

| Class | Triggers | Deployable |
| --- | --- | --- |
| Blocked | replacement, deletion or loss of `Retain` of a protected resource (`Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox`, any SES identity), including a `replace`/`destroy`/`orphan` marker in the saved diff; removal or change of an export in use; Cognito immutables (`UsernameAttributes`, `AliasAttributes`, `UsernameConfiguration`, `Schema`, client `GenerateSecret`, domain prefix); any DynamoDB key-schema change, more than one new GSI, a changed GSI, or a new GSI deployed with anything else; a cross-stack cycle or an edge against Data → Identity → App; the web distribution no longer serving the profile's `domainName`; a user pool before its SES identity exists; a stack in an unstable state; profile and assembly stacks that disagree | never |
| Domain | a modified or deleted Route 53 record; changed CloudFront aliases or certificate, Cognito callback or logout URLs, API CORS origins, `CORS_ORIGINS`, API custom domains | owner, with `--owner-approved <sha> --allow-domain-change` |
| Owner | any Data, Identity or SdiTest change; any Route 53 addition; any Cognito change in any stack; a gated-context change; an unused export removed; a retained resource orphaned | owner, with `--owner-approved <sha>` |
| App-only | everything else, in the App stack only | after review, with `--reviewed <sha>` |

**3. Deploy** the reviewed plan, from the same commit and the same `infra/cdk.out.prod`:

```sh
npm run deploy:prod -- deploy --reviewed <sha256 of diff.txt>          # App-only
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>    # owner-gated
```

It refuses when the commit, the profile values or the frozen assembly changed, re-reads the deployed templates and refuses when the diff no longer hashes to the approved sha256 (somebody deployed in between), applies the table above, then the gates: `VerifiedForSendingStatus=true` for every SES identity before an Identity deploy that touches a user pool, and `TableStatus` and every `IndexStatus` `ACTIVE` before a Data deploy. Only then it runs `cdk deploy <planned stacks> --app infra/cdk.out.prod --exclusively --method change-set`. For App-only diffs it passes `--require-approval never` (the script answers CloudFormation's broadening prompt, as §8.0 allows); every other deploy keeps `--require-approval broadening`, so the owner answers it in a terminal.

Today the SdiTest container image is built from the repository root, so most repository changes alter its asset hash and the full plan shows a SdiTest task-definition replacement (owner-gated). Plan App-only changes with `--stacks App`.

**Baseline.** `npm run baseline` fetches `origin/main` and fails when `HEAD` does not descend from it or the working tree has uncommitted or untracked files. Run it when starting a PR and before a plan.

**CI supply chain.** Actions are pinned to commit SHAs, `npm ci --ignore-scripts` installs without lifecycle scripts, `npm run deps:install-scripts` fails on a locked package with an install script that is not in `scripts/install-scripts-allowlist.json` (and rebuilds the allowlisted ones marked `rebuild`), and `npm audit --omit=dev` reports without failing the job.

**Riepilogo in italiano.** I deploy di produzione passano solo da `npm run deploy:prod`: il *plan* legge AWS in sola lettura, salva `diff.txt` e verifica le risorse protette, le export in uso, gli attributi immutabili di Cognito e il contesto di dominio; il *deploy* esegue esattamente il piano approvato. Le modifiche ai soli stack App richiedono `--reviewed <sha>`; Data, Identity, SdiTest, DNS e Cognito richiedono `--owner-approved <sha>`. I valori privati (e-mail, percorsi locali) arrivano da variabili d'ambiente e non vengono mai salvati nel repository. La guida completa in italiano arriva con PR-59.

## Operations and limits

API Lambda and HTTP API access logs retain one month, encrypted with the data KMS key. Logs omit request bodies and bearer tokens. CloudWatch alarms cover API errors and dead-letter backlog; wire their alarm actions to your incident channel before production. Existing account-level CloudTrail and security controls were not audited by this bounded review.

All dynamic web responses use no-cache for predictable config and auth transitions. CSP restricts scripts to self; `connect-src` currently allows HTTPS endpoints because API and Cognito endpoints are generated during deployment. Tighten it to exact deployed origins when introducing a custom domain. Custom DNS is optional as described below. The default two stacks do not add a paid NAT gateway, always-on server, external provider secret, or live SdICoop channel. The optional SdI TEST stack adds the separately documented always-on receiver and keeps production transport disabled.

Before processing live invoices: replace the bounded company-state document with per-entity storage for anticipated volume, configure backup restore drills and alert actions, establish tenant onboarding/roles, and complete the documented SdI/provider accreditation and fiscal validation work. S3 versioning is operational storage; it does not implement compliant digital preservation.

References: [S3 origin access control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html), [HTTP API JWT authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html), [Cognito PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/using-pkce-in-authorization-code.html), [CDK bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html).

## Single-company self-hosting

Multi-company mode is enabled by default. To deploy an instance restricted to one company, supply a strict boolean feature flag and the same company ID used when provisioning membership:

```sh
cd infra
AWS_PROFILE=dlt npm run synth -- -c stage=dev -c multiTenant=false -c selfHostedCompanyId=my-company
AWS_PROFILE=dlt npm run diff -- -c stage=dev -c multiTenant=false -c selfHostedCompanyId=my-company
AWS_PROFILE=dlt npm run deploy -- -c stage=dev -c multiTenant=false -c selfHostedCompanyId=my-company
```

`multiTenant` accepts only `true` or `false`; disabling it without a valid `selfHostedCompanyId` fails synthesis. Both the API environment (`MULTI_TENANT`, `SELF_HOSTED_COMPANY_ID`) and `/config.json` (`features.multiTenant`) are configured by this flag. The UI hides company switching, and the API limits visible companies and rejects selection of another company. Token verification, stored company membership and role checks still apply. Provisioning and sign-in are required in either mode. To deploy the default multi-company mode, omit these context values or explicitly pass `-c multiTenant=true`.

## Optional custom domain

Without domain context, the application continues to use its generated CloudFront hostname and creates no DNS records. To use a domain you control, provide all three context values together:

| Context | Existing resource required |
| --- | --- |
| `domainName` | A fully qualified hostname such as `openfatture.com` or `app.example.it`, without a scheme or trailing dot. |
| `hostedZoneId` | The Route 53 public hosted zone that contains this hostname, delegated to Route 53 in the domain's authoritative DNS. |
| `certificateArn` | An issued ACM certificate in **us-east-1**, in the deployment account, covering the exact hostname. A wildcard certificate covers only the matching subdomain level, not the zone apex. |

Domain registration, public hosted zone creation/delegation, certificate issuance, and DNS validation are separate operator actions. Supplying these context values imports the existing zone and certificate; the stack does not purchase a domain or create another zone or certificate. Review existing A/AAAA records for the chosen hostname before deployment: the stack creates its own aliases and does not overwrite records it does not own.

After the existing resources are ready, set their identifiers in task-specific shell variables and pass the same values to review and deployment:

```sh
cd infra
OPENFATTURE_DOMAIN=openfatture.com
OPENFATTURE_ZONE_ID=Z_REPLACE_WITH_EXISTING_ZONE_ID
OPENFATTURE_CERTIFICATE_ARN=arn:aws:acm:us-east-1:ACCOUNT_ID:certificate/CERTIFICATE_ID

AWS_PROFILE=dlt npm run synth -- -c stage=prod \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
AWS_PROFILE=dlt npm run diff -- -c stage=prod \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
AWS_PROFILE=dlt npm run deploy -- -c stage=prod \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
```

The distribution adds the hostname and its ACM certificate, then creates Route 53 A and AAAA alias records pointing to the distribution. `WebUrl` and the generated frontend configuration use the custom HTTPS origin. API CORS and Cognito callback/logout allowlists include both that origin and the distribution hostname. `CloudFrontUrl` additionally exposes the generated distribution URL when custom DNS is enabled.

A viewer-request CloudFront Function redirects requests arriving on the distribution hostname to the custom HTTPS origin before the SPA loads, preserving the path and query parameters. This ensures sign-in begins and ends on the same origin, where the browser stores its PKCE state. Canonical extensionless routes then receive the normal SPA rewrite. Use the custom URL after deployment and allow time for DNS and CloudFront propagation. Removing all three context values together restores the distribution URL and removes the stack-owned aliases; retaining imported domain registration, hosted zone, and certificate remains the operator's responsibility.

References: [CloudFront certificate region requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html), [Route 53 aliases to CloudFront](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-to-cloudfront-distribution.html), [CloudFront query string event format](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html).
