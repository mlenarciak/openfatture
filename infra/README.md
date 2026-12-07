# AWS deployment

The default target is the DLT account through profile `dlt`, Region `eu-south-1` (Milan). This creates an isolated application. It does not modify the existing DLT VPC, MySQL RDS, frontends, or the Robytour account.

Two stacks separate retained company records and identities from application code; an optional third, `Openfatture-<stage>-Identity`, holds the [mail identity](#mail-identity). DynamoDB has point-in-time recovery and deletion protection. S3 buckets are private, encrypted with a rotating KMS key and retained, with one bucket per retention class (see [Storage buckets](#storage-buckets)). SQS and a dead-letter queue are reserved for a future accredited transport adapter; this release does not consume them or claim successful SdI delivery. API mutations persist to DynamoDB with optimistic concurrency; the current bounded per-company document is a starter storage model, not a high-volume ledger.

An optional, separate [SdI TEST gateway](SDI-TEST-GATEWAY.md) uses ALB mTLS VERIFY and Fargate to receive full-size test SOAP messages into an isolated inbox. It defaults off, requires reviewed certificate/CA/peer-pin context, creates always-on billable resources, and keeps production transport disabled. Public operator readiness metadata is a separate paired context documented in that runbook.

CloudFront serves the Vite SPA from a private S3 origin with origin access control and rewrites extensionless routes to `index.html`. A generated `/config.json` points to the protected API and Cognito login. API Gateway requires an access token scope; the API independently verifies tokens and checks stored company membership. Cognito uses authorization code with PKCE, no client secret, admin-created users, short access tokens, revocation and refresh-token rotation. The browser keeps short-lived access tokens in session storage for the current tab and discards refresh tokens; sign out clears the stored token. Optional TOTP MFA can be enabled by administrators.

> [!WARNING]
> **Production deploys follow the [deploy boundary](../docs/deployment.md#deploy-boundary).** Never run the `deploy` or `infra:deploy` commands on this page with `-c stage=prod`: until roadmap PR-02 adds `npm run deploy:prod`, production deploys one stack at a time from a frozen, reviewed assembly, as the [interim path](../docs/deployment.md#until-pr-02-merges) describes. Use the `stage=prod` examples below only for their context values.

## Build and review

Run these from the repository root:

```sh
npm ci
npm run typecheck
npm test
npm run build
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:synth -- -c stage=dev -c alarmEmail=you@example.com
AWS_PROFILE=dlt AWS_REGION=eu-south-1 npm run infra:diff -- -c stage=dev -c alarmEmail=you@example.com
```

The initial review found no `CDKToolkit` stack in Milan. The account was subsequently bootstrapped and the production application deployed on 12 November 2026; see the [deployment record](../docs/deployment.md). For a new account/Region, review bootstrap permissions and the diff first. Bootstrapping and deploying create billable resources:

```sh
cd infra
AWS_PROFILE=dlt npx cdk bootstrap aws://509581811464/eu-south-1 --termination-protection
AWS_PROFILE=dlt npm run diff -- -c stage=dev -c alarmEmail=you@example.com
AWS_PROFILE=dlt npm run deploy -- -c stage=dev -c alarmEmail=you@example.com
```

These commands use `-c stage=dev`. Pass `-c alarmEmail=…` with the same address to synth, diff and deploy, like every other `-c` value: without it the alarms topic has no subscription and alarms and expiry notices reach nobody (synthesis prints an info about it; see [Alarms and expiry monitor](#alarms-and-expiry-monitor)). A `stage=prod` synthesis is refused unless it comes from `npm run deploy:prod` with the checked-in profile (see [Production deploy profile and preflight](#production-deploy-profile-and-preflight)); the production Data and App stacks (and SdiTest) enable termination protection, and turning it off on App is owner-gated (Data and SdiTest: blocked). Data resources are retained in both environments. Avoid renaming or moving resource construct IDs after the first deployment. The deploy writes ignored `infra/cdk-outputs.json` with the application URL, API URL, Cognito identifiers and table name. Web assets and generated configuration deploy together; no manual frontend rebuild with production identifiers is needed.

## Provision access

The public product entry is `/`, the invited company sign-in entry is `/login`, and the optional anonymous browser demo is `/demo`. Set `-c publicDemo=true` consistently for synthesis, diff and deployment to expose **Prova la demo**. This flag defaults to `false`, accepts only strict booleans, and is independent of `multiTenant`. It configures only browser behavior: generated runtime authentication remains `cognito`, API routes still require JWTs, and no demonstration data is inserted in DynamoDB. Demo documents, payments and clients live in tab-local `sessionStorage`; reset/exit controls are available throughout the demo. The local development API's `AUTH_MODE=demo` remains prohibited in Lambda/production.

The public OpenFatture deployment at `openfatture.com` keeps its complete context (stage, demo and tenant flags, the domain trio, the SdI TEST gateway and operator metadata) in [`infra/deploy/prod.context.json`](deploy/prod.context.json) and deploys **only** through `npm run deploy:prod`; see [Production deploy profile and preflight](#production-deploy-profile-and-preflight). Do not deploy production with hand-typed `-c` flags: omitting one silently reverts the aliases, CORS origins, Cognito callbacks or operator metadata.

Users sign in to `UsersV2` (the Identity stack's `UserPoolV2Id` output) wherever the stage has it, and to the legacy pool (App's `UserPoolId` output, unused there until PR-57) otherwise (PR-19). Sign-up is invite-only, and `admin-create-user` passes the gate. Replace `USER_POOL_ID` with that output and the example address with an independently verified operator address. Explicitly select email delivery because the [CLI defaults to SMS](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-create-user.html). Set `email_verified=true` only after verifying ownership of that address:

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

Production changes go through one command, `npm run deploy:prod` (`scripts/deploy-prod.ts`, `npm run deploy:prod -- --help` lists every option), in two steps: a **plan**, which only reads AWS, and a **deploy** of exactly the reviewed plan. There is no `--hotswap`, `--express` or pass-through of extra CDK flags. The CDK app enforces the boundary too: a `stage=prod` synthesis fails unless its context equals the checked-in profile and carries the `deployProfileSha` marker that only `deploy:prod` sets, so `npm run infra:deploy -- -c stage=prod` or a raw `cdk deploy -c stage=prod` stops before it can revert the domain or operator context.

**The profile.** [`infra/deploy/prod.context.json`](deploy/prod.context.json) holds the account, Region, expected stacks and the non-secret context, copied from the deployment records. The loader (`infra/src/deploy-profile.ts`) rejects unknown keys, booleans that are not booleans, an incomplete domain trio, SdI context the gateway parser refuses, and any value that looks like an e-mail address or key material. The tool reads only this committed file. Private values are never committed; `environmentContext` names the variable that supplies them. In the saved diff they are replaced by `<VARIABLE>`, and any other e-mail address or home-directory path (for example an earlier value still in the deployed template) by a placeholder:

| Variable | Context key | Required |
| --- | --- | --- |
| `OPENFATTURE_SDI_READINESS_FILE` | `sdiReadinessFile` (absolute path to the public readiness JSON) | yes |
| `OPENFATTURE_ALARM_EMAIL` | `alarmEmail` (the address subscribed to the alarms topic; see [Alarms and expiry monitor](#alarms-and-expiry-monitor)) | yes |

**Plan and deploy must run with the same AWS account and the same values of these variables.** The deploy refuses another account, or a variable set for one step and not the other; it deploys the frozen assembly, so the values themselves are not read again. Export them once per shell.

A new context key is added to the profile, to the allowlist in `infra/src/deploy-profile.ts` and, when it is owner-gated (`signupGate`, `arubaEnabled`), recorded by the stack that consumes it with `stack.templateOptions.metadata = { 'OpenFatture::GatedContext': { key: value } }` so the preflight sees its change. The preflight blocks a gated key that no template records.

**1. Plan** (read-only; credentials for the profile's account, checked with `sts get-caller-identity`):

```sh
export AWS_PROFILE=dlt OPENFATTURE_SDI_READINESS_FILE=/absolute/private/path/operator-readiness.json
export OPENFATTURE_ALARM_EMAIL=alarms@your-domain.example   # the human who receives the alarms
npm run baseline
npm run deploy:prod                    # every profile stack
npm run deploy:prod -- plan --stacks App
```

It fetches `origin/main` and refuses a dirty working tree (listing the paths) or a `HEAD` behind `origin/main`. It then builds, synthesizes `infra/cdk.out/prod` with `cdk synth --strict` and checks that every stack targets the profile's account and Region (the CDK CLI otherwise takes the Region from the AWS profile). It saves each deployed template (`cloudformation get-template`) under `deployed/` and writes the per-stack `cdk diff` against those templates to `diff.txt`, adding any termination-protection change, which `cdk diff` does not show. Finally it runs the preflight and records the commit, the profile digest, the assembly digest and the diff sha256 in `preflight.json`. Attach `diff.txt` and the printed summary to the PR. The plan prints the exact deploy command for its class, or `No differences: nothing to deploy`. The other read-only calls are `describe-stacks`, `list-imports`, and, for the gates, `describe-stack-resource`, `dynamodb describe-table`, `sesv2 get-email-identity`, `kms describe-key`, `logs describe-log-groups` (metadata only, never log events) and `apigateway get-account`. No call reads a secret.

Options: `--stacks` takes roles or stack names (`Data`, `Identity`, `App`, `SdiTest`). `--out <dir>` must stay under `infra/cdk.out/` or outside the repository: that directory is ignored by Git and excluded from the SdI image build context. `--skip-build` reuses existing build outputs for a quick review, and such a plan cannot be deployed.

**2. Preflight classes** (`scripts/deploy/preflight.ts`; the protected list is `infra/src/protected.ts`):

| Class | Triggers | Deployable |
| --- | --- | --- |
| Blocked | replacement, deletion or loss of `Retain` (`RetainExceptOnCreate` counts as retained) of a protected resource (`Ledger`, `DataKey`, `Artifacts`, `Outbox`, `OutboxDeadLetters`, `Users`, `UsersV2`, `Workspace`, `FiscalArchive`, `Backups`, `ProviderInbox`, `ConsentIpKey`, any SES identity), including a `replace`/`destroy`/`orphan` marker in the saved diff; a new value for a protected secret (`ConsentIpKey`: a changed generator or string, or a rotation schedule or target attachment on it or on a secret the preflight cannot resolve); in a deployed stack, any change to the frozen `Artifacts` bucket, to anything under its construct, such as its policy, or to a bucket policy, access point or notification that names it from anywhere else (tags aside; a stack that was never deployed creates it normally; see [Storage buckets](#storage-buckets)); a bucket policy, access point or S3 notification that names another protected bucket from outside that bucket's construct, in any stack (S3 keeps one policy per bucket, so it would replace the Data stack's); an `ObjectLockConfiguration` on a protected bucket, or a changed `ObjectLockEnabled`; removal or change of an export in use; Cognito immutables (`UsernameAttributes`, `AliasAttributes`, `UsernameConfiguration`, `Schema`, client `GenerateSecret`, domain prefix); any DynamoDB key-schema change, a changed GSI, more than one GSI creation or deletion per deploy (a rename is both), or a GSI creation or deletion deployed with anything else; a TTL change of more than one table, with any other resource change of its stack or a change to the template's Conditions, Mappings, Parameters or Transform, or in a template with a Transform or an `Fn::Transform`, or renaming an enabled TTL attribute, and TTL or stream view settings of a table that are not literal values (`ttl-alone`; outputs and a new stream with only its view type on the same table aside); termination protection turned off on Data, Identity or SdiTest; a cross-stack cycle or an edge against Data → Identity → App; with `--stacks`, a left-out dependency that is not deployed or has pending changes, or an import no deployed stack exports; the web distribution no longer serving the profile's `domainName`; a user pool before its SES identity exists; a stack in an unstable state; an SES identity or Route 53 record set the plan would create that already exists outside CloudFormation; profile and assembly stacks that disagree | never |
| Domain | a modified or deleted Route 53 record; changed CloudFront aliases or certificate, Cognito callback or logout URLs, API CORS origins, `CORS_ORIGINS`, the `Workspace` upload origin (an S3 `CorsConfiguration`), API custom domains | owner, with `--owner-approved <sha> --allow-domain-change` |
| Owner | any Data, Identity or SdiTest change; any Route 53 addition, including an ACM certificate DNS-validated in a hosted zone (CloudFormation writes its validation CNAME); any Cognito change in any stack, including the WAF association of a user pool, a web ACL that protects one and a function's `COGNITO_*` environment (PR-15); a custom resource added, changed or removed (only the web asset deployment with an unchanged handler is routine); a new IAM grant of a control-plane action (`cognito-idp`, `iam`, `cloudformation`, `route53`, DynamoDB, KMS, S3 or SES actions beyond the data plane, `*`, `NotAction`), a non-routine managed policy or a role trust beyond service principals; a resource-policy Allow for a principal other than an AWS service (another account, a user, `*`); in the App stack, a new grant on `DataKey`, `FiscalArchive`, `Artifacts` or `ConsentIpKey`, or of an S3, KMS or Secrets Manager action on every bucket, key or secret (`*`, a wildcard bucket, key or secret, `NotResource`): [deploy rule 4](../docs/deployment.md#deploy-boundary); a bucket policy, access point or notification for a bucket no stack of the plan defines; any Secrets Manager resource added, changed or removed (resource policies included), a new dynamic reference to a secret, or a function newly running as a role that may read secrets (`fiscal-credential`, PR-19); App termination protection turned off; a gated-context change; an unused export removed; a retained resource orphaned | owner, with `--owner-approved <sha>` at an interactive terminal |
| App-only | everything else, in the App stack only | after review, with `--reviewed <sha>` |

**3. Deploy** the reviewed plan, from `origin/main`. After the PR merges, check out the updated `main` and plan again: an identical diff keeps the approved sha256.

```sh
npm run deploy:prod -- deploy --reviewed <sha256 of diff.txt>                               # App-only
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>                         # owner-gated
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt> --allow-domain-change   # domain context
```

Deploy takes no `--stacks` or `--skip-build`: it uses the stacks and the build of its plan. It refuses when `HEAD` is not `origin/main`, or when the commit, the profile values or the frozen assembly changed since the plan. It re-reads the deployed templates into `recheck/` (the approved `diff.txt` and `deployed/` stay as reviewed) and refuses, printing both sha256 values, when the diff no longer hashes to the approved one (somebody deployed in between). It then applies the table above and the gates: `VerifiedForSendingStatus=true` for every SES identity before an Identity deploy that touches a user pool; `TableStatus` and every `IndexStatus` `ACTIVE` before a Data deploy; and, when the policy of a deployed KMS key changes, every log group whose `kmsKeyId` is that key still admitted by the new CloudWatch Logs condition ([ADR-0027](../docs/adr/0027-datakey-log-group-name-pattern.md)), in any stack or none; and, before a REST API stage starts writing access logs, a CloudWatch Logs role in the Region's API Gateway account settings ([Public `/v1` API](#public-v1-api)). Only then does it run `cdk deploy <planned stacks> --app infra/cdk.out/prod --exclusively --method change-set`.

- **App-only diffs** get `--require-approval never`: the script answers CloudFormation's broadening prompt, as §8.0 allows.
- **Owner-gated diffs** keep `--require-approval broadening` and need the owner at an interactive terminal. The tool asks the owner to type `deploy <first 12 characters of the sha256>`, and refuses when stdin or stdout is not a TTY. When the profile lists `ownerPrincipalArns` (caller ARN prefixes), the caller must also match one of them. The broadening prompt appears only for IAM or security-group broadening, so it is not an approval of the other changes; the typed confirmation is. On a workstation where agents use the owner's credentials, this stops non-interactive and copy-pasted runs but cannot prove who is typing. Agents never run owner-gated deploys, and a dedicated owner role in `ownerPrincipalArns` makes that enforceable.

The SdiTest container image's build context holds only the files its Dockerfile copies (the root and workspace `package.json` files, `package-lock.json` and `apps/sdi-gateway/src`). A change to any of those, a dependency update for example, alters its asset hash, and the full plan then shows a SdiTest task-definition replacement (owner-gated); the deploy profile and other sources never do. Plan App-only changes with `--stacks App`. This works only while Data has no pending changes: the plan blocks otherwise and names the stack to plan first.

**Baseline.** `npm run baseline` fetches `origin/main` and fails when `HEAD` does not descend from it or the working tree has uncommitted or untracked files. Run it when starting a PR and before a plan. `npm run baseline -- --no-fetch` skips the fetch (offline).

**CI supply chain.** Actions are pinned to commit SHAs, `npm ci --ignore-scripts` installs without lifecycle scripts, `npm run deps:install-scripts` fails on a locked package with an install script that is not in `scripts/install-scripts-allowlist.json` (and rebuilds the allowlisted ones marked `rebuild`), and `npm audit --omit=dev` reports without failing the job.

**Riepilogo in italiano.** I deploy di produzione passano solo da `npm run deploy:prod` (`npm run deploy:prod -- --help` elenca le opzioni); un synth `stage=prod` scritto a mano viene rifiutato. Prima del *plan* esegui `npm run baseline`. Il *plan* legge AWS in sola lettura, salva `diff.txt` in `infra/cdk.out/prod` e verifica le risorse protette, gli export in uso, gli attributi immutabili di Cognito, le risorse personalizzate, i permessi IAM privilegiati e il contesto di dominio. Il *deploy* esegue esattamente il piano approvato, da `origin/main`: dopo il merge fai di nuovo il plan su `main`, e un diff identico mantiene lo stesso sha256. Plan e deploy vanno eseguiti dallo stesso commit, con lo stesso account AWS e con le stesse variabili `OPENFATTURE_*` (vedi tabella): esportale una volta sola. Le modifiche al solo stack App richiedono `--reviewed <sha>`. Data, Identity, SdiTest, DNS, Cognito (compresi l'associazione WAF di un pool utenti, l'ACL che lo protegge e le variabili `COGNITO_*` di una funzione), risorse personalizzate, permessi IAM privilegiati e ogni modifica che può esporre un segreto (una risorsa Secrets Manager, comprese le resource policy, un nuovo riferimento dinamico a un segreto, una funzione che passa a un ruolo autorizzato a leggerli: `fiscal-credential`) richiedono `--owner-approved <sha>`, eseguito dal titolare in un terminale interattivo. Le modifiche al contesto di dominio richiedono anche `--allow-domain-change`, e solo il titolare può eseguirle. Le modifiche bloccate non sono mai distribuibili; tra queste una modifica del TTL insieme a qualunque altra modifica di risorse del suo stack, esclusi gli output e un nuovo stream con il solo tipo di vista sulla stessa tabella, o con una modifica di Conditions, Mappings, Parameters o Transform del template, o in un template con un Transform o un `Fn::Transform`, e impostazioni di TTL o del tipo di vista dello stream che non siano valori letterali (`ttl-alone`). Gli stack Data e App di produzione (e SdiTest) hanno la protezione dalla terminazione: disattivarla su App richiede il titolare, su Data e SdiTest è bloccato. Prima di cambiare la policy di una chiave KMS, il deploy verifica che ogni gruppo di log già cifrato con quella chiave resti ammesso. Usa `--stacks App` solo quando lo stack Data non ha modifiche in sospeso. I valori privati (e-mail, percorsi locali) arrivano da variabili d'ambiente e non vengono mai salvati nel repository. La guida completa in italiano arriva con PR-59.

## Mail identity

`Openfatture-<stage>-Identity` (`infra/src/identity-stack.ts`, plan PR-07 and §4.7, ADR-0004) gives the stage a verified sending identity **one deploy before** the user pool that sends through it (PR-15). It is built only when `mailDomain` is set, because its SPF and DMARC records reject every other sender of that domain; the production profile sets `mailDomain=openfatture.com`. Since PR-15 the same stack holds the user pool `UsersV2`; see [User pool UsersV2](#user-pool-usersv2).

| Resource | Value for `openfatture.com` |
| --- | --- |
| SES domain identity `SesIdentity` (eu-south-1, the Region Cognito in Milan requires) | `openfatture.com`, Easy DKIM with 2048-bit keys, email feedback forwarding off, default configuration set below. **Retained and protected**: `DeletionPolicy: RetainExceptOnCreate`, `UpdateReplacePolicy: Retain`, and the preflight blocks its replacement or deletion |
| DKIM | three `CNAME` records `<token>._domainkey.openfatture.com` → `<token>.dkim.eu-south-1.amazonses.com` (the Region-specific SES DKIM domain; older Regions use `dkim.amazonses.com`). The stack writes the identity's `DkimDNSTokenName`/`DkimDNSTokenValue` attributes |
| MAIL FROM `mail.openfatture.com` | `MX 10 feedback-smtp.eu-south-1.amazonses.com` and `TXT "v=spf1 include:amazonses.com -all"`. If the MX disappears SES falls back to `amazonses.com`: SPF no longer aligns, DKIM still does, so DMARC still passes |
| Domain SPF | `TXT "v=spf1 -all"` at `openfatture.com`: no server sends with the bare domain as envelope sender |
| DMARC | `TXT "v=DMARC1; p=reject"` at `_dmarc.openfatture.com` (subdomains inherit `p=reject`) |
| Configuration set `openfatture-<stage>` | reputation metrics on, sending on, bounces and complaints suppressed for this set; bounce and complaint events to the SNS topic `openfatture-<stage>-mail-feedback`. Only SES may publish to it, for this account and set; its policy **denies every subscription** until PR-38 adds the consumer and encryption, because the events carry recipient addresses |
| Alarms | `Reputation.BounceRate` > 0.02 (2%) and `Reputation.ComplaintRate` > 0.0005 (0.05%) for the dimension `ses:configuration-set=openfatture-<stage>`, hourly average, missing data ignored; the descriptions point to this section |
| Outputs | `MailIdentity`, `MailFromDomain`, `MailConfigurationSetName`, `MailFeedbackTopicArn` (no exports) |

The alarms measure OpenFatture's own mail, not the account, which other workloads share (R:aws-live-state §2). SES places the **whole account** under review at a 5% bounce rate or a 0.1% complaint rate, and may pause its sending at 10% or 0.5%, which bears on the account-placement decision of ADR-0001. The alarms notify the alarms topic of the App stack by its fixed name, `openfatture-<stage>-alarms` (PR-04), when they fire and when they recover, with a description in Italian and English like every other alarm: a name, not a reference, so Identity never depends on App, and `infra/test/identity.test.ts` fails if the App stack names its topic differently or wires its alarms elsewhere. CloudWatch does not validate alarm actions: **until PR-04's topic exists and its e-mail subscription is confirmed, the alarms notify nobody**. `npm run mail:check` warns while that is the case.

**What the records do not stop.** SPF `-all` and DMARC `p=reject` make receivers reject mail for `openfatture.com` from any other host. They do not stop principals of this AWS account: SES authorizes same-account senders through IAM alone, so any role with `ses:SendEmail` or `ses:SendRawEmail` on `*` can send DKIM-signed mail as `*@openfatture.com` once the identity is verified (the SEC-02 phishing vector). The account is shared with other workloads and is the Organizations management account, where SCPs do not apply (R:aws-live-state §2). This residual risk belongs to the account-placement decision (ADR-0001). PR-15's first real sender is Cognito (verification and sign-in codes to invited users); the owner settles the risk at that deploy, as [User pool UsersV2](#user-pool-usersv2) describes: a dedicated account, or the recorded acceptance of the interim placement for the invite-only pilot until an SES identity policy denies `ses:Send*` and identity changes to every principal except the OpenFatture senders.

**Context** (in `infra/deploy/prod.context.json` for production, `-c` flags for a self-hosted `dev` stage):

| Key | Meaning | Default |
| --- | --- | --- |
| `mailDomain` | The SES identity and From domain. Requires the custom domain trio and must be `domainName` or one of its subdomains, so its records belong in `hostedZoneId` | unset: no Identity stack |
| `dmarcReportMailbox` | Local part of the DMARC aggregate-report mailbox at `mailDomain`, for example `dmarc` → `rua=mailto:dmarc@openfatture.com`. Only the local part, so the profile holds no address and reports stay on our own domain. The saved `diff.txt` shows this one derived address unredacted, so the owner sees where reports go | unset: no `rua`, until the mailbox exists |
| `dnsCaa` | `true` publishes `CAA 0 issue "amazon.com"` at `mailDomain` | `false` **[U]** |

**[U] CAA (R:aws-live-state R13).** A CAA record that names only Amazon stops every other public CA from issuing certificates for the domain. ACM issues the CloudFront and future API certificates, so they keep working. The `sdi.openfatture.com` certificate comes from the AdE TEST CA, a private CA that should not check CAA, but this is **unverified**. Leave `dnsCaa` off until it is checked; a synthesis with `dnsCaa=true` prints the reminder.

**Existing records.** The stack owns every value of the apex `TXT` record set: a later TXT value at `openfatture.com` (a site verification, for example) is added in `identity-stack.ts`, never by hand, because the next stack update overwrites a hand-added value. Route 53 refuses to create a record set that already exists, so before any create the plan looks up each new record set by name and type, and the SES identity by name, read-only, and blocks (`dns-record-exists`, `ses-identity-exists`) instead of letting the deploy fail. Changing a record later (for example adding `dmarcReportMailbox`) modifies an existing DNS record: the preflight classes it as a domain change, deployed with `--owner-approved <sha> --allow-domain-change`.

**Deploy and verify (owner).** The first deploy is a new stack with Route 53 records, so the owner deploys it:

```sh
npm run deploy:prod -- plan --stacks Identity      # owner-gated: identity-stack and dns findings only
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>
npm run mail:check -- --wait 60                    # read-only; exits 0 once everything below holds
```

`npm run mail:check` (`scripts/mail-check.ts`) reads only the committed profile, `sts get-caller-identity`, `sesv2 get-email-identity` and `sns get-topic-attributes` of the alarms topic, plus DNS from the zone's authoritative name servers. It checks `VerifiedForSendingStatus=true`, DKIM `SUCCESS`, MAIL FROM `mail.openfatture.com` `SUCCESS`, the default configuration set, and the exact SPF, DMARC and MAIL FROM records. It exits **0** when everything holds, **2** at once when a check fails in a way waiting cannot fix (a missing identity, a wrong, missing or duplicate record, DKIM or MAIL FROM `FAILED`, another configuration set), and **1** when checks are still pending at the end of `--wait` (SES still verifying, or a throttled, expired-credential or network error, which it retries). It prints only the checks that change. DKIM verification usually takes minutes with Route 53 and can take up to 72 hours. PR-15's user pool deploy is refused until `VerifiedForSendingStatus=true` (the preflight's `ses-verified` gate). `mail:check` covers the production profile only. For a self-hosted `dev` stage, check the same by hand: `aws sesv2 get-email-identity --email-identity <mailDomain>` (`VerifiedForSendingStatus`, `DkimAttributes.Status`, `MailFromAttributes`, `ConfigurationSetName` = `openfatture-dev`), and `dig +short TXT <mailDomain> @<zone name server>`, the same for `_dmarc.<mailDomain>`, and `dig +short MX mail.<mailDomain> @<zone name server>`.

Then the owner sends one test message from the identity to their own mailbox and inspects the headers. Nothing in the repository sends mail:

```sh
aws sesv2 send-email --region eu-south-1 --configuration-set-name openfatture-prod \
  --from-email-address no-reply@openfatture.com --destination ToAddresses=OWNER_ADDRESS \
  --content 'Simple={Subject={Data="OpenFatture SES test"},Body={Text={Data="SPF, DKIM and DMARC alignment test."}}}'
```

The received message's `Authentication-Results` header must show `spf=pass` for `smtp.mailfrom=…@mail.openfatture.com`, `dkim=pass` with `header.d=openfatture.com`, and `dmarc=pass` for `header.from=openfatture.com`. Record the result (not the address) in the PR.

**A failed first deploy.** `DeletionPolicy: RetainExceptOnCreate` keeps the identity through every later update and through stack deletion, but when the create that made it rolls back, CloudFormation deletes it with the records, so a retry does not fail on an orphaned `openfatture.com` (`AlreadyExists`). The stack then sits in `ROLLBACK_COMPLETE`, which the plan blocks: CloudFormation can only delete it, and in prod the CDK CLI has already turned termination protection on. The owner reads the stack events for the cause, then:

```sh
aws cloudformation update-termination-protection --region eu-south-1 --stack-name Openfatture-prod-Identity --no-enable-termination-protection
aws cloudformation delete-stack --region eu-south-1 --stack-name Openfatture-prod-Identity
aws sesv2 get-email-identity --region eu-south-1 --email-identity openfatture.com   # must report NotFoundException
```

Fix the cause (for example move a hand-made record's values into the stack and delete the record), then plan again. If `ses-identity-exists` reports an identity that no stack owns and nothing sends through, delete it with `aws sesv2 delete-email-identity --email-identity openfatture.com` before planning; if something does send through it, stop and decide with the owner of that workload.

**When a reputation alarm fires.** Until PR-38 the feedback topic has no subscriber, so SNS delivers the bounce and complaint events to nobody: nothing records which addresses bounced. Suppressed addresses are listed with `aws sesv2 list-suppressed-destinations --region eu-south-1`. To stop OpenFatture's mail while you investigate, pause only its configuration set: `aws sesv2 put-configuration-set-sending-options --region eu-south-1 --configuration-set-name openfatture-<stage> --no-sending-enabled` (resume with `--sending-enabled`; the stack keeps `SendingEnabled: true`). Act before the account-level thresholds: SES reviews the whole shared account at 5% bounces or 0.1% complaints.

**Riepilogo in italiano.** Lo stack `Openfatture-<stage>-Identity` crea l'identità di invio verificata in SES (`openfatture.com`, regione eu-south-1) un deploy prima del pool utenti di PR-15: Easy DKIM (tre CNAME verso `<token>.dkim.eu-south-1.amazonses.com`), dominio MAIL FROM `mail.openfatture.com` (MX e SPF verso amazonses.com), un configuration set dedicato `openfatture-<stage>` con metriche di reputazione, soppressione di mancati recapiti e segnalazioni, eventi verso il topic SNS `openfatture-<stage>-mail-feedback` (nessuna iscrizione ammessa fino a PR-38, perché gli eventi contengono gli indirizzi dei destinatari) e allarmi oltre il 2% di mancati recapiti e lo 0,05% di segnalazioni, inviati al topic `openfatture-<stage>-alarms` di PR-04 quando scattano e quando rientrano. **Gli allarmi non notificano nessuno finché quel topic non esiste e la sua iscrizione e-mail non è confermata**; `npm run mail:check` lo segnala. SES mette in revisione l'intero account (condiviso con altri carichi) al 5% di mancati recapiti o allo 0,1% di segnalazioni, e può sospenderne l'invio al 10% o allo 0,5%. Lo stack pubblica anche `v=spf1 -all` sul dominio e `_dmarc` con `p=reject`: i destinatari rifiutano la posta a nome di `openfatture.com` inviata da altri server, ma non quella inviata da altri utenti o ruoli di questo account AWS con permesso `ses:SendEmail`. Questo rischio residuo appartiene ad ADR-0001: il titolare lo chiude al deploy di PR-15, il primo che invia posta reale (account dedicato, oppure accettazione registrata della collocazione provvisoria per la fase pilota su invito finché una policy dell'identità SES non neghi l'invio a chiunque non sia OpenFatture). Lo stack esiste solo se è impostato `mailDomain`; `dmarcReportMailbox` (solo la parte locale, per esempio `dmarc`) aggiunge `rua` quando la casella esiste, e il `diff.txt` salvato mostra quell'indirizzo in chiaro; `dnsCaa` resta disattivato finché non si verifica l'effetto sul certificato SdI emesso dall'AdE **[U]**. Lo stack gestisce tutti i valori TXT di `openfatture.com`: un nuovo valore (per esempio una verifica di sito) va aggiunto in `identity-stack.ts`, mai a mano, perché il successivo aggiornamento dello stack sovrascrive un valore aggiunto a mano. Il *plan* controlla in sola lettura che i record da creare e l'identità SES non esistano già, e altrimenti si blocca (`dns-record-exists`, `ses-identity-exists`); modificare un record esistente richiede `--owner-approved <sha> --allow-domain-change`. L'identità SES è protetta: resta a ogni aggiornamento e alla cancellazione dello stack, ma se la creazione iniziale fallisce CloudFormation la elimina insieme ai record. Lo stack resta allora in `ROLLBACK_COMPLETE`: il titolare legge gli eventi, disattiva la protezione dalla cancellazione, elimina lo stack, verifica che `aws sesv2 get-email-identity --email-identity openfatture.com` risponda `NotFoundException`, corregge la causa e rifà il *plan* (comandi sopra). Il primo deploy lo esegue il titolare: `npm run deploy:prod -- plan --stacks Identity`, poi `deploy --owner-approved <sha>`. Poi `npm run mail:check -- --wait 60` attende `VerifiedForSendingStatus=true` e DKIM `SUCCESS`: esce con 0 se tutto è pronto, con 2 subito se un controllo è sbagliato e l'attesa non può correggerlo (record errato o mancante, identità mancante, DKIM o MAIL FROM `FAILED`), con 1 se alla scadenza qualcosa è ancora in corso. `mail:check` controlla solo il profilo di produzione; per uno stage `dev` self-hosted usa i comandi `aws sesv2 get-email-identity` e `dig` indicati sopra. Un messaggio di prova verso la casella del titolare deve mostrare `spf=pass`, `dkim=pass` e `dmarc=pass` nelle intestazioni; registra nel PR il risultato, non l'indirizzo. **Quando scatta un allarme di reputazione:** fino a PR-38 nessuno riceve gli eventi di mancato recapito, quindi non resta traccia degli indirizzi; quelli soppressi si elencano con `aws sesv2 list-suppressed-destinations --region eu-south-1`, e l'invio di OpenFatture si sospende solo per il suo configuration set con `aws sesv2 put-configuration-set-sending-options --configuration-set-name openfatture-<stage> --no-sending-enabled` (si riprende con `--sending-enabled`).

## User pool UsersV2

`UsersV2` (plan §4.7, PR-15, [ADR-0004](../docs/adr/0004-identity-stack-and-cognito-pool-v2.md), [ADR-0019](../docs/adr/0019-invite-only-sign-up.md)) lives in the Identity stack. Identity now reads Data (the Ledger, for invite codes, and the DataKey), and App reads Identity: Data → Identity → App, checked by the cycle test.

The legacy pool `Users` stays in Data, retained, empty and explicitly exported until OPS-B; its client `WebClient` and domain `HostedLogin` stay in App, unused, until PR-57. Where the stage has `UsersV2`, it is the stage's one sign-in pool (PR-19): the SPA's `config.json` names `WebClientV2` and its managed-login domain, the [session token handler](#session-token-handler) redeems its codes, and `/v1`, `/api` and the legacy HTTP API's JWT authorizer accept only its tokens. Both pools have 0 users.

| Resource | Settings |
| --- | --- |
| `UsersV2` (protected, `Retain`) | Email usernames, **case-insensitive** (`Test.User@…` signs in as `test.user@…`). `email` is required, confirmed by a 6-digit code, and confirmed again before a change takes effect (`AttributesRequireVerificationBeforeUpdate=[email]`). Deletion protection. Essentials tier with choice-based sign-in: password or **email OTP**; a user who has set up TOTP cannot sign in with an email code alone. Password of 12+ characters, no composition rules (SEC-08). Optional TOTP. Recovery by verified email. Self sign-up behind the invite gate below. No custom attributes: tenancy and roles live in DynamoDB. No threat protection (the Plus tier is not assumed) |
| Email | SES `DEVELOPER` from `OpenFatture <no-reply@openfatture.com>` through the configuration set `openfatture-<stage>`, so bounces, complaints and reputation alarms are the ones described in [Mail identity](#mail-identity) |
| `PreSignUp` trigger | The invite gate (below). Reserved concurrency 3, 5 s timeout, log group encrypted with the DataKey. Its role may only `UpdateItem` items whose key starts with `INVCODE#`, and may use the DataKey only through DynamoDB |
| `CustomMessage` trigger | Every email Cognito sends, in Italian or English according to the `locale` attribute (Italian when it is missing or another language): sign-up and resent code, password reset, a new email address, an email confirmation the user asked for, sign-in code, administrator invitation. The code sits in its own paragraph. Reserved concurrency 2; no data access |
| `WebClientV2` | Public client (no secret), authorization code flow. The SPA and PR-19's token handler always send PKCE, which Cognito cannot enforce. Scopes `openid email profile`. The only callback is `https://openfatture.com/auth/callback` and the only sign-out URL is `https://openfatture.com/` (not the cloudfront.net host). Explicit flow `ALLOW_USER_AUTH` only, with refresh-token rotation (10 s grace), so there is **no `ALLOW_REFRESH_TOKEN_AUTH`**: refresh goes through `/oauth2/token`. Access and ID tokens last 15 minutes and the refresh token 30 days; revocation is on and user-existence errors are hidden. Write attributes are `email` (Cognito requires every required attribute to be writable; a new address takes effect only once verified), `name`, `locale` and `zoneinfo` |
| `LoginV2`, `LoginV2Branding` | Managed login v2 on the prefix domain `openfatture` (`https://openfatture.auth.eu-south-1.amazoncognito.com`: no account ID in the URL), with the app's violet primary button (6.6:1 contrast) and logo (`infra/src/login-branding.ts`). The pages follow the `lang` parameter; their accessibility is outside our control (plan §2.1.1) |
| `OperatorsGroup` | The group `operators` (SEC-08). Only an AWS administrator adds members. The pool cannot require TOTP for one group: the operator console refuses members without it (PR-34) |
| In App | `EdgeUsersV2Association` puts the pool behind the edge ACL ([Public `/v1` API](#public-v1-api)). The API Lambda gets `COGNITO_V2_USER_POOL_ID` and `COGNITO_V2_CLIENT_ID`, so `/v1` and `/api` then accept only UsersV2 access tokens with the `openid` scope, and the token handler's `COGNITO_OAUTH_DOMAIN` and `COGNITO_OAUTH_CLIENT_ID` (PR-19). The HTTP API's JWT authorizer trusts the same pool and client. The preflight treats all of these as Cognito settings: only the owner deploys a change to them |
| Outputs | `UserPoolV2Id`, `WebClientV2Id`, `LoginV2Url`; the pool ID, pool ARN and client ID are exported for App |

**The invite gate** (`signupGate=invite`). The pre-sign-up trigger lets a self-service sign-up through only when the `SignUp` request carries an invite code. The code goes in `ClientMetadata` (or `ValidationData`) under `invite_code`. The trigger consumes one use with a conditional `UpdateItem` on `INVCODE#<sha256>` / `CODE`.

**Legal acceptance at sign-up** (PR-24). Every self-service sign-up also carries, in the same `ClientMetadata`, the versions of the legal texts the user accepted: `terms_version`, `privacy_version` and `onerous_clauses_version` (the separate, specific approval of the terms' onerous clauses, arts. 1341–1342 c.c.; it follows the terms version). They are the dates in [`legal/legal.json`](../legal/README.md). While the gate is `invite`, a sign-up with neither a code nor a link is refused with `[invite_required]` first. Without all three versions, or with one dated after today (Europe/Rome), the trigger refuses the sign-up before a code is used. Otherwise it consumes the code and records them as `CONSENT#<sub>` items with a conditional `PutItem`. Its role may write that partition only (`dynamodb:LeadingKeys` `CONSENT#*`, no `ReturnValues`), never a `USER#` item or an invite code. The trigger does not check that the versions are current: the API compares them with the versions in force (`GET /v1/me/consents`), so a new text never needs an Identity deploy.

Managed login cannot carry a code, so its own sign-up page is refused. The SPA's sign-up page (PR-30) collects the code and calls `SignUp`; the user then enters the emailed code and signs in through managed login.

A refusal is `[<code>] <text>`, with the text in the language of the `locale` attribute (both languages when it is unknown). Cognito answers `SignUp` with `UserLambdaValidationException` and the message `PreSignUp failed with error [<code>] <text>.`. Clients find the code anywhere in that message (`rejectionCode` in `apps/api/src/identity/messages.ts`, `/\[([a-z_]+)\]/`) and show their own copy:

| Code | When |
| --- | --- |
| `consent_required` | `terms_version`, `privacy_version` or `onerous_clauses_version` missing, not a `YYYY-MM-DD` date, or later than today, or `onerous_clauses_version` other than `terms_version`; checked before a code is consumed |
| `invite_required` | neither a code nor an activation link, while the gate is `invite`; checked first |
| `invite_invalid` | unknown, used-up or expired code (deliberately not told apart) |
| `email_disposable` | the email domain or one of its parents is on the vendored [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains) list (CC0, commit `dca9932`, `apps/api/src/identity/disposable-domains.json`); checked before a code is consumed |
| `activation_link_invalid`, `activation_link_not_allowed` | a platform activation link (`activation_link`, PR-50; an empty field counts as absent) replaces the code. While the gate is `invite`, only a link from an account an operator flagged `platform_pilot` is accepted. No link is issued before PR-50, so every token is refused |
| `sign_up_method_unavailable` | any sign-up other than `SignUp` and `AdminCreateUser` (there is no federated provider) |

**How uses are counted:**

- `AdminCreateUser` (an AWS administrator) passes without a code.
- A use is consumed as soon as the trigger passes, even if the user never confirms the email (or if recording the acceptance fails right after, which fails the sign-up). Issue codes with the number of uses you mean to hand out, and create a new code when one is lost this way.
- A sign-up takes its use once. The code item records the Cognito user names (generated IDs, never addresses) that took a use, so a retried trigger call is recognised instead of taking a second use or refusing the user. Cognito retries a slow trigger, and the SDK retries a stalled call (1.5 s, once). A new `SignUp` call after an error is a new sign-up with a new user name, and takes a new use.

**Context** (the production profile sets `signupGate`; the other keys keep their defaults):

| Key | Meaning | Default |
| --- | --- | --- |
| `signupGate` | `invite`, the closed gate. Recorded in the Identity template (`OpenFatture::GatedContext`), so the preflight makes any change owner-only. `open` needs every legal text reviewed and the controller named in `legal/legal.json`: until then the profile loader refuses it before any AWS call and the Identity stack refuses to synthesize it ([legal/README.md](../legal/README.md#opening-sign-up)) | `invite` |
| `authDomainPrefix` | The managed login prefix domain. If `openfatture` is taken in the Region, use `openfatture-login` (§4.7) | `openfatture` (prod), `openfatture-<stage>` |
| `identityPool` | `false` leaves the pool out. Use it only for the first Identity deploy of a fresh environment, before SES has verified its identity | `true` |

**Deploy (owner).** Data first, if it has a pending diff, because the plan blocks dependants of an undeployed Data diff. Then Identity, then App; both are owner-gated as Cognito changes. Before the Identity deploy:

1. `npm run mail:check` exits 0. The plan's `ses-verified` gate refuses the pool until SES reports `VerifiedForSendingStatus=true`.
2. The account decision: either take D-01, or accept its documented migration method. That method (ADR-0001) is a Cognito user-migration trigger in the new account, which authenticates against this pool at first sign-in. The same decision settles the same-account SES risk described in [Mail identity](#mail-identity): a dedicated account, or the interim placement accepted for the invite-only pilot. Record the choice in the deploy PR.

```sh
npm run deploy:prod -- plan --stacks Identity      # owner: identity-stack, cognito, gated-context; gate ses-verified
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>
npm run deploy:prod -- plan --stacks App           # needs the Identity exports, so it plans after Identity is deployed
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>
```

**When a deploy fails:**

- **Service-linked role.** The first `DEVELOPER` email configuration makes Cognito create the service-linked role `AWSServiceRoleForAmazonCognitoIdpEmailService` with the deploying credentials.
- **Identity rolls back after the pool was created.** CloudFormation keeps the empty pool (`Retain`). Turn its deletion protection off in the Cognito console and delete it, then plan again. `aws cognito-idp list-user-pools --max-results 60 --region eu-south-1` shows it as `openfatture-prod-users-v2`.
- **App rolls back with `WAFUnavailableEntityException`.** A new web ACL takes up to a few minutes to reach Cognito. The pool association waits for the REST association and for the DNS-validated API domain, which takes minutes on a first deploy. A rollback deletes the new ACL, so plan again and redeploy: the next attempt waits the same way.
- **Fresh environment** (a rebuild, or the move of D-01): deploy Identity with `identityPool: false` in its profile first and wait for `mail:check`. Then remove the key and deploy Identity and App again.
- **Rollback.** With 0 users, rolling back the pool itself is trivial.

**Checks after the deploy (owner, real mail).** Use an address you own and a code from [Invite codes](#invite-codes). Type secrets at a prompt (`read -rs`), never on the command line, and revoke the code afterwards.

```sh
read -rsp 'Password (12+ characters): ' PASSWORD; echo; read -rsp 'Invite code: ' CODE; echo
aws cognito-idp sign-up --region eu-south-1 --client-id <WebClientV2Id> --username Test.User@<your domain> --password "$PASSWORD" \
  --user-attributes Name=email,Value=Test.User@<your domain> Name=locale,Value=it --client-metadata "$(jq -nc --arg c "$CODE" --slurpfile l legal/legal.json '{invite_code: $c, terms_version: $l[0].documents.terms.version, privacy_version: $l[0].documents.privacy.version, onerous_clauses_version: $l[0].documents.terms.version}')"
aws cognito-idp confirm-sign-up --region eu-south-1 --client-id <WebClientV2Id> --username test.user@<your domain> --confirmation-code <emailed code>
aws cognito-idp initiate-auth --region eu-south-1 --client-id <WebClientV2Id> --auth-flow USER_AUTH \
  --auth-parameters "$(jq -nc --arg p "$PASSWORD" '{USERNAME: "test.user@<your domain>", PREFERRED_CHALLENGE: "PASSWORD", PASSWORD: $p}')"
```

- The verification email arrives in Italian from `no-reply@openfatture.com`, with `dkim=pass` in `Authentication-Results`.
- `invite-codes status` shows one use fewer.
- The user has three acceptance records (`source: sign_up`): `aws dynamodb query --table-name <Ledger> --key-condition-expression 'pk = :p' --expression-attribute-values '{":p":{"S":"CONSENT#<sub>"}}' --projection-expression 'sk, accepted_at, #s' --expression-attribute-names '{"#s":"source"}'`, with the `sub` from `admin-get-user`.
- `initiate-auth` with the lower-case address returns an `AuthenticationResult`. Its access token has no `openid` scope, so `curl -H "Authorization: Bearer <AccessToken>" https://api.openfatture.com/v1/me` answers `401` `invalid_token`, which shows that `/v1` checks the scope. The positive check is a sign-in at `https://openfatture.com/login` once PR-19 is deployed ([Session token handler](#session-token-handler)).
- A `sign-up` with a new address (a `+` alias of yours; the confirmed one would only answer `UsernameExistsException`) and without `--client-metadata` fails with `[invite_required]`. With only the invite code it fails with `[consent_required]`, and the code keeps its use. With a disposable domain such as `mailinator.com` it fails with `[email_disposable]`.

Record the results in the PR, never the address or the code. Delete the test user with `aws cognito-idp admin-delete-user` when you are done.

### Invite codes

An operator creates, checks and revokes codes with the AWS credentials of the production account. `create` and `revoke` write to the production Ledger, so they ask for a typed confirmation at an interactive terminal: an agent, a pipe or CI gets a refusal. `status` and `revoke` ask for the code at a prompt. A code is never accepted on the command line, where shell history and npm's debug log would keep it.

```sh
npm run invite-codes -- create --uses 1 --expires-in-days 30 --label pilot-wave-1   # confirm with "create 1"; prints each code once
npm run invite-codes -- status                                                      # asks for the code
npm run invite-codes -- revoke                                                      # asks for the code, confirm with "revoke"; uses left → 0
npm run invite-codes -- create --count 3 --dry-run                                  # writes nothing
```

- A code is 12 characters (`XXXX-XXXX-XXXX`, 60 random bits). Case, spaces, hyphens and O/I/L typed for 0/1 are accepted.
- Only the code's sha256 is stored, together with:
  - the uses left and the expiry;
  - the creation time and an optional label;
  - the last use and the Cognito user names that took a use;
  - a revocation time, if revoked.
- **The code is printed once.** Hand it to the invitee through a private channel and keep it nowhere else (no ticket, chat log or file).
- `--label` is an operator note such as `pilot-wave-1`, never a name or an address. Limits: `--uses` 1–100, `--expires-in-days` 1–365, `--count` 1–50.
- Each item carries `ttl` = expiry + 30 days. Once PR-14 turns on the Ledger's TTL, expired codes stay readable (`status`) for 30 days and then disappear; until then they stay.
- `--table <name> --region <region>` targets a self-hosted dev stage instead of the production profile.

### UsersV2 in italiano

**Il pool.** `UsersV2` è il nuovo pool utenti nello stack Identity, che ora legge lo stack Data (Ledger e DataKey) ed è letto da App. Il vecchio pool resta in Data, conservato, vuoto ed esportato fino a OPS-B; il suo client e il suo dominio restano in App, inutilizzati, fino a PR-57. Dove lo stage ha `UsersV2`, è l'unico pool di accesso (PR-19): la SPA, il gestore dei token di sessione, `/v1`, `/api` e l'authorizer dell'API HTTP usano solo `UsersV2` e `WebClientV2`. Entrambi i pool hanno 0 utenti.

Caratteristiche del pool:
- nomi utente email **senza distinzione tra maiuscole e minuscole**;
- email obbligatoria e confermata con un codice di 6 cifre, anche prima di un cambio di indirizzo;
- protezione dalla cancellazione;
- piano Essentials con accesso tramite password o **codice via email** (chi ha attivato il TOTP non può accedere con il solo codice);
- password di almeno 12 caratteri, senza regole di composizione;
- TOTP facoltativo;
- nessun attributo personalizzato: tenant e ruoli stanno in DynamoDB.

**Email.** Partono da `no-reply@openfatture.com` tramite SES e il configuration set `openfatture-<stage>`, in italiano o in inglese secondo l'attributo `locale` (in italiano se manca). Il codice è in un paragrafo a sé.

**Il client `WebClientV2`.**
- È pubblico e usa il flusso con codice di autorizzazione. La SPA e il gestore dei token di PR-19 inviano sempre PKCE, che Cognito non può imporre.
- Ruota il refresh token **senza `ALLOW_REFRESH_TOKEN_AUTH`**: il rinnovo passa da `/oauth2/token`.
- Token di accesso e ID durano 15 minuti, il refresh token 30 giorni.
- Può scrivere `email`, `name`, `locale` e `zoneinfo`. Cognito richiede che ogni attributo obbligatorio sia scrivibile; un nuovo indirizzo vale solo dopo la conferma.

**Login e gruppo `operators`.** Il login gestito v2 è sul dominio `openfatture.auth.eu-south-1.amazoncognito.com`, senza l'ID dell'account, con i colori e il logo dell'app. Il gruppo `operators` lo gestisce solo un amministratore AWS. Il TOTP per gli operatori lo impone la console operatore (PR-34).

**App.** Associa al pool la stessa ACL WAF `edge`: 100 richieste per IP ogni 5 minuti verso Cognito, riconosciute dall'intestazione `x-amzn-cognito-client-id`, dall'host `*.amazoncognito.com` o da `X-Amz-Target`. Passa inoltre all'API `COGNITO_V2_USER_POOL_ID` e `COGNITO_V2_CLIENT_ID`, quindi `/v1` accetta solo i token di accesso di UsersV2. Il preflight tratta associazione, ACL e queste variabili come impostazioni Cognito: le cambia solo il titolare.

**Registrazione su invito.** Il trigger di pre-registrazione accetta una registrazione solo con un codice d'invito nella richiesta `SignUp`: in `ClientMetadata` (o `ValidationData`), chiave `invite_code`. Con il gate chiuso, una registrazione senza codice né link è rifiutata per prima con `[invite_required]`. Ogni registrazione porta anche le versioni accettate dei testi legali (`terms_version`, `privacy_version` e `onerous_clauses_version`, l'approvazione specifica delle clausole vessatorie dei termini): senza, è rifiutata con `[consent_required]` prima di consumare il codice; con, il trigger le registra come elementi `CONSENT#<sub>`. Consuma un utilizzo con un aggiornamento condizionale di `INVCODE#<sha256>`, una sola volta per registrazione: se Cognito o l'SDK ripetono la chiamata, il trigger la riconosce. Una nuova chiamata `SignUp` dopo un errore è una nuova registrazione e consuma un nuovo utilizzo. Il login gestito non può trasportare il codice, quindi la pagina di registrazione della SPA (PR-30) lo raccoglie e chiama `SignUp`.

Cognito risponde con `UserLambdaValidationException` e il messaggio `PreSignUp failed with error [<codice>] <testo>.`. Il client ricava il codice con `/\[([a-z_]+)\]/` e mostra un testo suo. Il testo del trigger è nella lingua dell'utente, o in entrambe se è ignota. I codici sono:
- `invite_required`: manca il codice (o il link);
- `consent_required`: mancano le versioni accettate (`terms_version`, `privacy_version`, `onerous_clauses_version`), una non è una data `AAAA-MM-GG` o è successiva a oggi, oppure `onerous_clauses_version` è diversa da `terms_version`; il controllo avviene prima di consumare il codice;
- `invite_invalid`: codice sconosciuto, esaurito o scaduto, senza distinguere;
- `email_disposable`: il dominio email, o un suo dominio padre, è nell'elenco CC0 dei domini temporanei incluso nel repository; il controllo avviene prima di consumare il codice;
- `activation_link_invalid` e `activation_link_not_allowed`: un link di attivazione (PR-50) sostituisce il codice solo se emesso da un account `platform_pilot` (un campo vuoto conta come assente); finché PR-50 non esiste, ogni link è rifiutato;
- `sign_up_method_unavailable`: ogni registrazione diversa da `SignUp` e `AdminCreateUser`.

Un utilizzo si consuma anche se l'utente non conferma poi l'email: in quel caso crea un nuovo codice.

**Deploy (titolare).** Prima Data, se ha modifiche in sospeso; poi Identity e App, entrambi con `--owner-approved`. Prima di Identity:
- `npm run mail:check` deve uscire con 0;
- il titolare prende la decisione D-01 oppure accetta il metodo di migrazione documentato (trigger di *user migration*, ADR-0001), chiudendo così anche il rischio SES dello stesso account. La scelta va registrata nella PR del deploy.

**Se un deploy fallisce:**
- **Ruolo collegato al servizio.** La prima configurazione email `DEVELOPER` fa creare a Cognito il ruolo `AWSServiceRoleForAmazonCognitoIdpEmailService`.
- **Pool rimasto dopo un aggiornamento fallito di Identity.** Il pool vuoto resta: disattiva la protezione dalla cancellazione dalla console Cognito, eliminalo e rifai il *plan*.
- **App annullato con `WAFUnavailableEntityException`.** Una nuova ACL impiega qualche minuto a raggiungere Cognito; l'associazione del pool attende quella dell'API REST e il dominio dell'API validato via DNS. Il rollback elimina la nuova ACL: rifai il *plan* e il deploy, che attenderà allo stesso modo.
- **Ambiente nuovo.** Il primo deploy di Identity usa `identityPool: false`. Attendi che `npm run mail:check` esca con 0, poi togli la chiave e rifai il deploy di Identity e App.

**Chiavi di contesto.**
- `signupGate`: `invite`; `open` è rifiutato finché i testi legali non sono rivisti e il titolare non è indicato in `legal/legal.json`, e ogni cambio richiede il titolare del progetto.
- `authDomainPrefix`: `openfatture`, con ripiego `openfatture-login`.
- `identityPool`.

**Verifiche dopo il deploy.** Il titolare le esegue con i comandi `sign-up`, `confirm-sign-up` e `initiate-auth` riportati sopra, digitando password e codice a un prompt (`read -rsp`) e passandoli come JSON con `jq`. Si aspetta:
- un'email di verifica in italiano da `no-reply@openfatture.com` con `dkim=pass`;
- un utilizzo in meno sul codice;
- tre registri di accettazione (`source: sign_up`) nella partizione `CONSENT#<sub>` dell'utente;
- l'accesso con l'indirizzo in minuscolo;
- `401 invalid_token` su `/v1/me` con quel token, perché non ha lo scope `openid`;
- con un nuovo indirizzo (un tuo alias `+`), `[invite_required]` senza codice, `[consent_required]` con il solo codice (che non perde l'utilizzo) e `[email_disposable]` con un dominio temporaneo.

Nella PR si registra l'esito, mai l'indirizzo o il codice. Alla fine si revoca il codice e si elimina l'utente di prova.

**Codici d'invito.** Li crea, controlla e revoca un operatore con le credenziali AWS dell'account di produzione:
- `npm run invite-codes -- create --uses 1 --expires-in-days 30 --label pilot-wave-1`;
- `status` e `revoke` chiedono il codice a un prompt, mai sulla riga di comando;
- `create` e `revoke` chiedono una conferma digitata in un terminale interattivo, quindi gli agenti non possono usarli;
- `--dry-run` non scrive nulla.

Limiti: `--uses` 1–100, `--expires-in-days` 1–365, `--count` 1–50; `--table` e `--region` servono per uno stage dev.

Il codice (`XXXX-XXXX-XXXX`) viene stampato **una sola volta**: consegnalo in privato e non conservarlo altrove. Si salva solo il suo sha256, con utilizzi rimasti, scadenza, etichetta, ultimo utilizzo ed eventuale revoca. L'etichetta è una nota (per esempio `pilot-wave-1`), mai un nome o un indirizzo. Quando PR-14 attiverà il TTL del Ledger, i codici scaduti resteranno leggibili per 30 giorni e poi verranno eliminati; fino ad allora restano.

## Session token handler

`/v1/session*` (plan §4.7, PR-19, [ADR-0020](../docs/adr/0020-session-token-handler.md); routes in [apps/api/README.md](../apps/api/README.md#v1-the-public-contract)) keeps a signed-in browser's refresh token in an encrypted `__Host-of_rt` cookie on `api.<domain>`; the SPA keeps only the 15-minute access and ID tokens, in memory. In App:

| Resource | Settings |
| --- | --- |
| `SessionCookieKey` | The secret `openfatture/<stage>/session-cookie-key`: 64 random letters and digits generated by Secrets Manager in-stack (`GenerateSecretString`), never in the template, never seen by a person. Encrypted with the AWS-managed `aws/secretsmanager` key (no `DataKey` grant), no resource policy, no rotation. Granted to the API function only; as for every secret without a resource policy, an account administrator can read it too. Not retained: losing or replacing it signs every browser out, nothing more |
| API function | `secretsmanager:GetSecretValue` and `DescribeSecret` on that secret only (`SESSION_COOKIE_KEY_ARN`). It derives the AES-256 key with HKDF and reads the secret once per container. `COGNITO_OAUTH_DOMAIN` and `COGNITO_OAUTH_CLIENT_ID` name the sign-in pool's managed-login domain and client; `SESSION_ORIGIN` and `SESSION_REDIRECT_URI` the web origin and its `/auth/callback` |
| `config.json` | `auth.domain` and `auth.clientId` of the sign-in pool: `https://openfatture.auth.eu-south-1.amazoncognito.com` and `WebClientV2` in production. The login URL is built from the `authDomainPrefix` context, so App imports nothing new from Identity |
| Edge ACL | `/v1/session*`: 100 requests per IP per 5 minutes, and `POST /v1/session` (a sign-in, which costs a call to the pool) 20 (rule `sign-in-per-ip`). The token handler's own calls to the pool (exactly `/oauth2/token` or `/oauth2/revoke` on the managed-login host, no `X-Amz-Target`) are outside the 100-request pool rule ([Public `/v1` API](#public-v1-api)). Gateway and WAF error responses carry `Access-Control-Allow-Credentials: true`, so the web app reads a block or a throttle on its credentialed session calls |
| CSP | `connect-src 'self' https://api.<domain> <HTTP API endpoint>` ([Operations and limits](#operations-and-limits)) |

**Deploy (owner).** The secret is a fiscal-credential resource (plan §8.0, [deploy rule 4](../docs/deployment.md#deploy-boundary)): creating it, and any change to it or to who may read it, is owner-approved even in an App-only diff; the preflight reports it as `fiscal-credential` and the grant as `iam-privileged`. The same App diff moves `/api`'s JWT authorizer and the function's `COGNITO_*` environment to the sign-in pool and changes the edge ACL that protects `UsersV2` (`cognito`), and narrows the HTTP API's CORS to the canonical origin, which the preflight treats as domain context (`domain-context`). Deploy after PR-15's Identity and App deploys (the plan needs the Identity exports):

```sh
npm run deploy:prod -- plan --stacks App
npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt> --allow-domain-change
```

**Checks after the deploy.** Sign in at `https://openfatture.com/login` with a `UsersV2` account: the workspace opens (or the "your workspace isn't ready" page without a membership). In the browser's developer tools, `api.openfatture.com` holds `__Host-of_rt` (HttpOnly, Secure, SameSite Strict) and neither `localStorage` nor `sessionStorage` holds a token. Reload, open a second tab: still signed in. Copy the cookie's value, sign out, then replay it: `curl -si -X POST https://api.openfatture.com/v1/session/refresh -H 'Origin: https://openfatture.com' -H 'OpenFatture-CSRF: 1' -H 'Cookie: __Host-of_rt=<value>'` answers `401 session_expired` (the token was revoked); without the CSRF header, `403 csrf_check_failed`. Discard the copied value. Also check that `curl -si -X POST 'https://api.openfatture.com/v1/%2573ession' -H 'Origin: https://openfatture.com' -H 'OpenFatture-CSRF: 1'` does not reach the token handler (a `404`, not a `422`): if API Gateway decoded the path once more than WAF does, a double-encoded sign-in would escape the session rate rules [U].

**Limits.**
- A session lasts 30 days from the sign-in: WebClientV2 rotates the refresh token on every refresh but never extends its validity.
- Replays. A refresh token that was rotated out stays valid for WebClientV2's 10-second grace period, so a copied cookie replayed within it works once more. After the grace period a replay gets `401`, the cookie is deleted and the replayed token is revoked. Cognito does not document whether revoking a rotated-out token also ends the newer token of the same session [U], so the newer token stays valid until it is used, revoked or expires. Ending the whole session on a replay needs a server-side session record, which is not part of this design.
- Access tokens are JWTs verified offline: one issued before a sign-out stays accepted by `/v1` and `/api` until it expires (15 minutes at most).
- The token handler needs the custom domain: without one, the API's host is not same-site with the web app, the browser refuses the cookie, and a reload asks to sign in again. A stage without `UsersV2` signs in to the legacy client, whose refresh tokens last 1 day, not 30.
- Sign-out answers `204` and deletes the cookie even when Cognito does not confirm the revocation within 2 seconds; the API logs that as an error (`The refresh token could not be revoked at sign-out`). A copy of the cookie made before then stays usable until the session's 30 days end.
- Residual load risk. The token handler calls the pool from the API's shared outbound addresses, which the edge ACL counts like any client: 2,000 requests per address per 5 minutes. A sign-in costs one call (20 per attacker IP per 5 minutes), a replayed cookie whose token is dead two (token and revocation; 100 per IP under the `/v1/session*` rule, and it needs a cookie of an invited account). WAF evaluates rates every few tens of seconds, so a burst passes a limit by some hundreds of requests first. An attacker with about 20 to 100 addresses could get an API address blocked at the pool for some minutes: every sign-in and refresh then answers `503` (the web app keeps its tokens and retries). Watch the `openfatture-<stage>-edge-api-per-ip` metric and the API's `Cognito is unavailable` log line.

*In italiano.* Il gestore dei token di sessione tiene il refresh token di un browser in un cookie `__Host-of_rt` cifrato su `api.<dominio>`; la SPA tiene in memoria solo i token di accesso e ID da 15 minuti. La chiave è il segreto `openfatture/<stage>/session-cookie-key`, generato da Secrets Manager nello stack, mai nel template né visto da una persona, cifrato con la chiave gestita da AWS e concesso in lettura solo alla funzione API (un amministratore dell'account può comunque leggerlo). È una risorsa del gruppo delle credenziali fiscali (piano §8.0): la sua creazione e chi può leggerlo richiedono l'approvazione del titolare, come, nello stesso diff, lo spostamento dell'authorizer di `/api` su `UsersV2`, la modifica dell'ACL che protegge il pool e la riduzione del CORS dell'API HTTP all'origine canonica (contesto di dominio: `--allow-domain-change`). La CSP ammette connessioni solo all'app, a `https://api.<dominio>` e all'API HTTP fino a PR-57. Una sessione dura 30 giorni dall'accesso, perché la rotazione non estende la validità. Dopo l'uscita, un token di accesso già emesso resta valido fino alla scadenza (al massimo 15 minuti); se Cognito non conferma la revoca entro 2 secondi, l'uscita riesce comunque e l'API registra un errore. Rischio residuo: le chiamate del gestore al pool partono dagli indirizzi condivisi dell'API, contati dall'ACL come quelli di ogni client; qualche decina di indirizzi ostili potrebbe farli bloccare per alcuni minuti (accessi e rinnovi rispondono `503`). Senza dominio personalizzato il browser rifiuta il cookie e dopo un ricaricamento bisogna accedere di nuovo. Dopo il deploy: accesso su `https://openfatture.com/login`, cookie `__Host-of_rt` (HttpOnly, Secure, SameSite Strict) su `api.openfatture.com`, nessun token in `localStorage` o `sessionStorage`, sessione mantenuta dopo un ricaricamento e in una nuova scheda; dopo l'uscita, il valore del cookie copiato prima riceve `401 session_expired`.

## Public `/v1` API

`infra/src/api-v1.ts` adds the public contract to the App stack (plan §4.1, PR-10, [ADR-0010](../docs/adr/0010-docs-path-and-regional-rest-api.md)). The legacy HTTP API keeps serving `/api/*` for the web app until PR-57.

- **`ApiV1`**, a regional REST API (a REST API stage, unlike an HTTP API, takes a WAF ACL): `ANY /v1/{proxy+}` and `GET /health`, by Lambda proxy integration to the existing `Api` function, with **no API Gateway authorizer**. Fastify authenticates (session tokens now, API keys later) and answers every error as a problem ([apps/api/README.md](../apps/api/README.md#v1-the-public-contract)). Stage `<stage>`, throttled at 100 requests per second with bursts of 200, X-Ray on. Access logs go to the retained, DataKey-encrypted `ApiV1AccessLogs` group (one month) with the request ID, method, resource, status, latencies, the WAF result and the gateway error type; never `Authorization`, other headers, the query string or the caller's IP. `cloudWatchRole` is off: the API Gateway CloudWatch Logs role is an account-wide setting this stack never manages.
- **Edge problems.** Gateway responses turn API Gateway's own errors into English problem+json from the same catalogue: an unknown path (`404 route_not_found` instead of `403 Missing Authentication Token`, also when the request carries `Authorization: Bearer …`, which API Gateway otherwise answers as a malformed SigV4 header), a WAF block (`403 request_blocked`, `Retry-After: 60`), the stage throttle (`429 rate_limited`, `Retry-After: 1`), an oversized body (`413`), an integration failure (`502`) or timeout (`504`). The 4xx and 5xx defaults catch every other gateway error (`404 route_not_found`: with no authorizer, API key, validator or resource policy, any other gateway 4xx means no method matched; `500 internal_error`). They carry `OpenFatture-Version`, `Content-Language: en` and API Gateway's `x-amzn-RequestId` (also in `request_id`), and allow the web origin to read them and their `Retry-After` (CORS).
- **WAF ACL `edge`** (regional, `openfatture-<stage>-edge`), associated with the stage: the AWS IP-reputation list, 2,000 requests per IP per 5 minutes, 100 per IP per 5 minutes on `/v1/session*` (the token handler, PR-19), and 300 per IP per 5 minutes on `/v1/fatturapa*` (the worker's 20 executions, PR-20). The session rule matches the URL-decoded, normalised (`NORMALIZE_PATH_WIN`: `.`, `..`, `//` and `\` resolved) and lower-cased path, so `/v1/./session` or `/v1/x/../session` is counted too; the Lambda refuses such paths anyway (`404`, see [apps/api/README.md](../apps/api/README.md#v1-the-public-contract)). A fifth rule refuses a declared body of 6,000,000 bytes or more (`Content-Length`) with a WAF custom response, `413 payload_too_large` in the problem shape: such a body cannot fit a synchronous Lambda invoke (6 MB, the event included), and API Gateway would otherwise answer a retryable `502`. The body is `application/json` (a WAF custom response cannot name `application/problem+json`), and its `request_id` is WAF's own request ID, filled by WAF's label interpolation (`${awswaf:request_id:}`; [U] check it on the first deploy, see below). A request with no `Content-Length` (chunked) over 6 MB still gets the `502`. The same ACL protects `UsersV2` (PR-15; the association lives in App) with a sixth rule: 100 requests per IP per 5 minutes to the user pool (plan §4.9). It matches what Cognito forwards, which carries `x-amzn-cognito-client-id` (managed login and API calls alike), as well as a `Host` ending in `.amazoncognito.com` and `X-Amz-Target: AWSCognitoIdentityProviderService.*`, except the pool's `/oauth2/token` and `/oauth2/revoke` (PR-19): only the token handler calls them, server to server from the API's few outbound addresses, which 100 requests would soon block for every user, and nothing can be guessed there. They stay under the 2,000-request rule, and the browsers' calls to the token handler under the 100-request `/v1/session*` rule. CloudWatch metrics are on; sampled requests are off, because WAF keeps every header of a sample for 3 hours, `Authorization` included (plan §5.3); WAF logging is not on either (it needs an `aws-waf-logs-*` log group, outside the DataKey name pattern). The path patterns use alternation, not groups (`^/v1/session|^/<stage>/v1/session`): AWS WAF's regex syntax has no capturing subexpressions.
- **With the domain context**, `api.<domainName>`: a regional ACM certificate created in the stack and validated by DNS in the existing zone, a TLS 1.2 regional custom domain, a base-path mapping with no base path (so `/v1/…` and `/health` are the same paths as in Fastify), and an A alias record. The `execute-api` endpoint is then disabled, so the domain is the only way in. Without the domain context the API stays on its `execute-api` URL and no DNS or certificate is created. The record is IPv4 only (A); an AAAA record needs a dual-stack regional domain, a later change.
- **The fatturapa worker** (`infra/src/fatturapa-worker.ts`, PR-20, SEC-12): the `FatturapaWorker` Lambda (output `FatturapaWorkerFunctionName`; Node 24, arm64, 1024 MB, 25 s (the plan's 30 s, shortened to finish before the API's 29 s), reserved concurrency 20, X-Ray, the retained and DataKey-encrypted `FatturapaWorkerLogs` group) runs the `/v1/fatturapa/*` validation and render checks for the API, which invokes it synchronously. Its role (`FatturapaWorkerRole`) has **no data permission**: `logs:CreateLogStream` and `logs:PutLogEvents` on its own log group and the X-Ray actions, nothing else, so no DynamoDB, Secrets Manager, KMS or S3, and no managed policy (`AWSLambdaBasicExecutionRole` would grant logs on every log group) (`infra/test/fatturapa-worker.test.ts`). The `Api` role gets `lambda:InvokeFunction` on the worker's unqualified ARN only, and `FATTURAPA_WORKER_FUNCTION` names it; no resource-based permission exists, so nothing else can invoke it. The preflight keeps it so: rule `isolated-role` gives the owner any other grant on the worker's role, and any grant that lets another role or a service invoke or change the worker (`scripts/test/preflight.test.ts`). The PRs whose operations read or write `Workspace` (PR-23, PR-38, PR-42) add their own prefix-scoped grant, which also needs the DataKey and so the owner ([deploy rule 4](../docs/deployment.md#deploy-boundary)). The code is bundled locally at synth with the same esbuild options as the worker's bundle test ([apps/fatturapa-worker/README.md](../apps/fatturapa-worker/README.md#bundle)), deterministically, so a plan shows a code change only when the code changed.
- **Acceptance records** (PR-24, plan §5.6): `ConsentIpKey` (`openfatture/<stage>/consent-ip-key`) is a Secrets Manager secret the stack generates and retains, on the protected list, and only the `Api` role reads it (`CONSENT_IP_KEY_SECRET_ARN`). `POST /v1/me/consents` stores an HMAC-SHA256 of the client address (API Gateway's `sourceIp`) under that key, never the address, so a table export alone cannot reverse it. Never rotate it: stored hashes would stop matching. The records themselves are `CONSENT#<sub>` items in the Ledger ([legal/README.md](../legal/README.md#acceptance-records)); the API reads and writes them with its existing table grant.
- `apiV1BaseUrl` in `/config.json` and the `ApiV1Url` output give `https://api.<domainName>/v1` (or the `execute-api` URL plus `/v1`). The `ApiV1ServerErrors` alarm (`openfatture-<stage>-api-v1-server-errors`) notifies the alarms topic, and the daily expiry monitor checks the new certificate.

**Before the first deploy (owner).** The diff is owner-gated: it adds a Route 53 record and a DNS-validated certificate (§8.0).

1. The REST stage writes access logs, so API Gateway in `eu-south-1` needs a CloudWatch Logs role in its account settings. Check it with `aws apigateway get-account --region eu-south-1 --query cloudwatchRoleArn`; the deploy refuses to start while it is empty (gate `apigateway-logging-role`). It is an account-wide setting shared with any other workload in the account, so the owner sets it once by hand, for example a role trusted by `apigateway.amazonaws.com` with the managed policy `AmazonAPIGatewayPushToCloudWatchLogs`, then `aws apigateway update-account --region eu-south-1 --patch-operations op=replace,path=/cloudwatchRoleArn,value=<role ARN>`. Never let a stack manage it.
2. No record may exist yet at `api.openfatture.com`: the plan blocks when one does (`dns-record-exists`).
3. During the deploy, CloudFormation waits until ACM has validated the certificate through its CNAME, usually a few minutes. If it waits much longer, check that the validation CNAME appeared in the zone.

**After the deploy.**

```sh
curl -si https://api.openfatture.com/v1/me | head -n 20          # 401, application/problem+json, Request-Id: req_…
curl -si -H 'Accept-Language: it' https://api.openfatture.com/v1/me | grep -i '^content-language'   # it
curl -si https://api.openfatture.com/nothing | head -n 5         # 404 route_not_found (from API Gateway)
curl -si -H 'Authorization: Bearer x' https://api.openfatture.com/nothing | head -n 5   # 404 route_not_found too, not a SigV4 403
curl -si --path-as-is -H 'Authorization: Bearer x' 'https://api.openfatture.com/v1/%2e%2e/api/companies' | head -n 5   # 404 problem+json, never legacy JSON
curl -s https://api.openfatture.com/v1/meta/codes/natura | head -c 200
head -c 6000000 /dev/zero | curl -si -H 'Content-Type: application/json' --data-binary @- https://api.openfatture.com/v1/fatturapa/validate | head -n 12   # 413 problem from WAF; request_id is not the literal ${awswaf:request_id:}
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" https://api.openfatture.com/v1/me   # 200 with a current-pool session
```

**Manual WAF check (acceptance).** From one disposable IP address (never a shared office address: it is blocked for several minutes), send about 2,500 requests within 5 minutes and count the status codes. Aim at an unrouted path: API Gateway answers it with its `404 route_not_found` problem without invoking the Lambda, and WAF still counts it. Two requests at a time stay far below the stage throttle (100 per second), so no `429` mixes in:

```sh
seq 2500 | xargs -P 2 -I{} curl -s -o /dev/null -w '%{http_code}\n' https://api.openfatture.com/waf-check | sort | uniq -c
```

At a typical 20–40 requests per second this takes one to two minutes. Expect `404` first, then `403` (`request_blocked`) once the IP passes 2,000 requests: WAF evaluates rates every few tens of seconds, so a few hundred requests beyond the limit still pass. If the run ends before the block shows, run it again within the 5 minutes. The block lifts a few minutes after the rate drops. For the session rule, `seq 400 | xargs -P 2 … https://api.openfatture.com/v1/session` (a `403 csrf_check_failed` problem from the Lambda since PR-19) blocks after about 100; these requests reach the Lambda, so a few `429 rate_limited` from its in-process limiter can appear before the block. Record the counts in the PR or the deployment record. In CloudWatch, the `openfatture-prod-edge-api-per-ip` and `openfatture-prod-edge-session-per-ip` metrics of the ACL show the blocked requests.

**Cost.** A web ACL is $5 per month plus $1 per rule (seven since PR-19, well within the 1,500 WCU included) and $0.60 per million requests; REST API requests are $3.50 per million. At pilot volume that is about $12–13 per month. The session cookie key and the consent IP key (PR-24) are $0.40 per month each. The fatturapa worker costs nothing idle (Lambda is billed per use).

**Riepilogo in italiano.** `infra/src/api-v1.ts` aggiunge allo stack App la REST API regionale `ApiV1` (`ANY /v1/{proxy+}` e `GET /health` verso la Lambda `Api` esistente, senza authorizer di API Gateway: autentica Fastify), con throttling di stage 100/200, X-Ray e log di accesso cifrati senza `Authorization`, intestazioni, query string né IP. Gli errori generati da API Gateway (percorso sconosciuto, anche con `Authorization: Bearer …`, blocco WAF, throttling, corpo troppo grande, errore o timeout dell'integrazione e, tramite i default 4xx e 5xx, ogni altro errore del gateway) sono problemi problem+json in inglese, con `OpenFatture-Version`, `Content-Language: en` e l'ID di richiesta di API Gateway (`x-amzn-RequestId`). L'ACL WAF regionale `edge`, associata allo stage, applica la lista di reputazione IP di AWS, 2.000 richieste per IP ogni 5 minuti, 100 per IP ogni 5 minuti su `/v1/session*` (sul percorso decodificato, normalizzato e in minuscolo, quindi anche `/v1/./session`) e 300 per IP ogni 5 minuti su `/v1/fatturapa*`, e rifiuta con `413 payload_too_large` un corpo dichiarato di 6.000.000 di byte o più, che non entrerebbe in un'invocazione Lambda. La Lambda `FatturapaWorker` (1024 MB, 25 s, concorrenza riservata 20) esegue per l'API la validazione e la generazione di `/v1/fatturapa/*` senza alcun permesso sui dati (nessun DynamoDB, Secrets Manager, KMS o S3, nessuna policy gestita: solo il proprio gruppo di log e X-Ray); solo il ruolo dell'API può invocarla, e la regola di preflight `isolated-role` chiede il titolare per qualunque altro permesso. Il `413` del WAF è `application/json` (un limite del WAF) e il suo `request_id` è l'ID di richiesta del WAF, da verificare al primo deploy; un corpo oltre 6 MB senza `Content-Length` (chunked) riceve ancora il `502` di API Gateway. Gli allarmi `FatturapaWorkerErrors` e `FatturapaWorkerThrottles` segnalano errori del worker e la concorrenza esaurita. Il segreto `ConsentIpKey` (`openfatture/<stage>/consent-ip-key`, generato dallo stack, conservato e protetto, letto solo dall'API) è la chiave dell'HMAC con cui `POST /v1/me/consents` registra l'indirizzo IP di chi accetta i testi legali: si salva solo l'hash, mai l'indirizzo, e la chiave non va mai ruotata. Le regole WAF non conservano richieste campione, che includerebbero l'intestazione `Authorization`. Con il contesto di dominio crea `api.<domainName>`: certificato ACM regionale validato via DNS, dominio regionale TLS 1.2, mappatura senza base path e un record A; l'endpoint `execute-api` viene disattivato. Il primo deploy richiede il titolare (record DNS e certificato validato via DNS) e, prima, il ruolo CloudWatch Logs di API Gateway nelle impostazioni dell'account in `eu-south-1`: è un'impostazione condivisa da tutto l'account, la imposta il titolare a mano e lo stack non la gestisce mai (il deploy si rifiuta finché manca). Dopo il deploy esegui le verifiche `curl` qui sopra e il controllo manuale del WAF da un indirizzo IP usa e getta, verso un percorso non instradato (`/waf-check`, a cui risponde API Gateway senza invocare la Lambda) e con due richieste alla volta, sotto il throttling dello stage: circa 2.500 richieste in 5 minuti devono produrre `404` e poi `403 request_blocked` dopo circa 2.000. Costo stimato: circa 10–11 USD al mese.

## Operations and limits

API Lambda, HTTP API and `/v1` REST API access logs retain one month, encrypted with the data KMS key. Logs omit request bodies and bearer tokens. Every alarm notifies the alarms topic (see [Alarms and expiry monitor](#alarms-and-expiry-monitor)). Existing account-level CloudTrail and security controls were not audited by this bounded review.

**Data key and log groups.** CloudWatch Logs may use the data KMS key only for log groups named `Openfatture-<stage>-*` or `/aws/lambda/Openfatture-<stage>-*` in the stack's account and Region. Keep the log-group and function names that CloudFormation generates (they start with the stack name), or give an explicit name with that prefix (`Openfatture-<stage>-`, or `/aws/lambda/Openfatture-<stage>-` for a Lambda group). The Data and App stacks refuse, at synth time, a stack name without the prefix. `infra/test/log-groups.test.ts` fails on any log group of any stack outside the pattern, and the deploy refuses a key-policy change that would lock out a log group already using the key. See [ADR-0027](../docs/adr/0027-datakey-log-group-name-pattern.md) for the reasons, the pre-approval check and the post-deploy check. *In italiano:* CloudWatch Logs può usare la chiave KMS dei dati solo per i gruppi di log `Openfatture-<stage>-*` o `/aws/lambda/Openfatture-<stage>-*` dell'account e della Regione dello stack. Lascia i nomi generati da CloudFormation oppure, per un nome esplicito, usa il prefisso `Openfatture-<stage>-`: altrimenti `infra/test/log-groups.test.ts` fallisce. Motivi, controllo prima dell'approvazione e verifica dopo il deploy: [ADR-0027](../docs/adr/0027-datakey-log-group-name-pattern.md).

Every web object is uploaded with `Cache-Control: no-cache`, the safe default for the SPA shell, `/config.json`, the guides and the legal texts (`/legal/<version>/*.md`, fetched by the legal pages), which must never stay in a browser after a deploy. `/status` is the static `status.html` (the router's `STATIC_PAGES`), so it loads even when the app does not; `/.well-known/security.txt` is a plain file (RFC 9116; renew its `Expires` before `apps/web/test/legal.test.ts` fails). Content-hashed bundles under `/assets/*` and the fonts under `/fonts/*` use the `AssetCache` policy: one year at the edge (a minimum TTL above 0 caches despite the object's `no-cache`; origin errors keep CloudFront's 10-second error caching). A viewer-response function (`AssetCacheHeaders`) then serves **successful** `/assets/*` responses as `Cache-Control: public, max-age=31536000, immutable`; an error such as a 404 is never made immutable. Every other behaviour also overrides `Cache-Control: no-cache` in its response headers policy, as defence in depth; `/fonts/*` files are not hashed, so browsers revalidate them against the edge cache. Removing the `/assets/*` behaviour (for example by a revert) falls back to `no-cache`, never to a year-long browser cache. Each deploy invalidates `/*`. Every response carries `Permissions-Policy` (camera, microphone, geolocation, payment, USB and the other powerful features off; the clipboard stays available) and `Cross-Origin-Opener-Policy: same-origin`; sign-in is a full-page redirect, so COOP breaks no flow. CSP restricts scripts to self, and `connect-src` to the app itself, `https://api.<domain>` and the legacy HTTP API's endpoint until PR-57 (PR-19): sign-in is a full-page navigation to managed login and the API redeems the code, so no Cognito origin is needed. To name the HTTP API without a dependency cycle, its CORS allows the canonical origin only (the SPA router sends the CloudFront host there anyway). A stage without a custom domain cannot name its generated API hosts that way, and allows `https://*.execute-api.<region>.amazonaws.com`. Custom DNS is optional as described below. The default two stacks do not add a paid NAT gateway, always-on server, external provider secret, or live SdICoop channel. The optional SdI TEST stack adds the separately documented always-on receiver and keeps production transport disabled.

**Docs site (`/docs/*`, PR-12).** The docs build (`apps/docs/dist`) deploys with the App stack through its own `DocsDeployment`, below the `docs/` prefix of the same web bucket. The SPA's `WebDeployment` excludes `docs/*`, so neither deployment prunes the other's files. The `/docs/*` behaviour uses the same origin and the same `SpaRouter` function, with caching disabled. For `/docs/` paths the function maps a directory to its `index.html` and never falls back to the SPA. It also redirects `/docs` by `Accept-Language` and the old `*.html` guides with a 301. `/docs/_astro/*` and `/docs/pagefind/*` are edge-cached and compressed like `/assets/*`; every docs deploy invalidates `/docs/*`. A missing key (S3's 403) gets a 404 with the bilingual `/docs/404.html`. The behaviours share their own response-headers policy, `DocsHeaders`: the same security and isolation headers, and a CSP whose script hashes come from the reviewed allowlist `apps/docs/csp-hashes.json`. Synthesis scans the docs build it deploys and fails on an inline script the allowlist does not name, on a header over CloudFront's 1,783 characters, without a docs build or its 404 page, and with a web build containing `docs/`. Details: [apps/docs/README.md](../apps/docs/README.md). *In italiano:* la documentazione si pubblica con lo stack App, con un proprio `DocsDeployment` sotto il prefisso `docs/` del bucket web; il deploy della SPA esclude `docs/*`. `/docs/_astro/*` e `/docs/pagefind/*` sono in cache e compressi sull'edge, e un file assente riceve un 404 con `/docs/404.html`. Il comportamento `/docs/*` ha una propria policy `DocsHeaders`, con la CSP costruita dagli hash dell'elenco autorizzato `apps/docs/csp-hashes.json`. La sintesi analizza la build che pubblica e fallisce per uno script inline non autorizzato o senza la build della documentazione.

Before processing live invoices: replace the bounded company-state document with per-entity storage for anticipated volume, configure backup restore drills, confirm the alarms e-mail subscription (see [Alarms and expiry monitor](#alarms-and-expiry-monitor)), establish tenant onboarding/roles, and complete the documented SdI/provider accreditation and fiscal validation work. S3 versioning is operational storage; it does not implement compliant digital preservation.

References: [S3 origin access control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html), [HTTP API JWT authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html), [Cognito PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/using-pkce-in-authorization-code.html), [CDK bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html).

## Storage buckets

The Data stack holds four buckets, one per retention class ([ADR-0021](../docs/adr/0021-storage-classes-and-retention.md), roadmap §4.9 and §5.6). Each one is retained, private, TLS-only and bucket-owner enforced (no ACLs), is encrypted with the `DataKey` (with an S3 bucket key) and sends no S3 notifications. Roadmap PR-11 creates `Workspace`, `FiscalArchive` and `Backups` without granting access to anyone: the PRs that write to them (PR-21, PR-31, PR-42, PR-43, PR-45, and the fatturapa worker's file operations from PR-23 on) add their own narrow grants. A new App grant on `FiscalArchive` or the `DataKey` needs the owner ([deploy rule 4](../docs/deployment.md#deploy-boundary)), and only the Data stack may give a protected bucket a policy, an access point or notifications.

| Bucket | Holds | Protection | Lifecycle |
| --- | --- | --- | --- |
| `Artifacts` | the version-pinned SdI TEST trust store, never tenant data | versioned; **frozen**: once deployed, the preflight blocks any change to the bucket or its policy, even with owner approval | none |
| `Workspace` | test-mode artifacts (`test/`), canonical renders (`renders/`), prepared files (`prepared/`), imports, exports (`downloads/`); `kyc/` is reserved | unversioned; CORS allows only `POST` (presigned POST) from `https://<domainName>` | `test/` 90 days; `renders/` and `prepared/` 400 days; `imports/` 30 days; `downloads/` 7 days; incomplete multipart uploads 1 day |
| `FiscalArchive` | live fiscal originals and receipts, copied at the terminal SdI outcome; received invoices; `rejected/`; `audit/` | versioned; Object Lock with **no default retention**: writers set governance retention per object; the bucket policy denies any other lock mode, legal holds, a default rule and replication; only the break-glass role may bypass a lock | none |
| `Backups` | the weekly DynamoDB exports (PR-45) | versioned | current versions 90 days, noncurrent versions 1 more day; incomplete multipart uploads 1 day |

**Uploads come from the canonical origin only.** The `Workspace` CORS rule admits `https://<domainName>`, the only origin the Data stack knows (the App's `cloudfront.net` host would be a reference from Data to App, a cycle). A browser on the `*.cloudfront.net` host, which the App still serves and accepts as a sign-in origin, gets a CORS error on a presigned POST, and a stack without a custom domain (dev, self-hosted) has no CORS rule at all, so browser uploads fail there. PR-42 must redirect the `cloudfront.net` host to the domain, or show a clear error, before it ships the upload UI.

Find a bucket's name from its logical ID (`Workspace2F8C78CC`, `FiscalArchiveF2BE8571`, `Backups9A29A52D`). The Data stack also exports each name and ARN for the App stack.

```sh
bucket() { aws cloudformation describe-stack-resource --stack-name Openfatture-prod-Data --logical-resource-id "$1" --query StackResourceDetail.PhysicalResourceId --output text; }
WS=$(bucket Workspace2F8C78CC) FA=$(bucket FiscalArchiveF2BE8571) BK=$(bucket Backups9A29A52D)
```

**After the Data deploy that creates them**, check them read-only:

```sh
aws s3api get-object-lock-configuration --bucket "$FA"      # {"ObjectLockConfiguration": {"ObjectLockEnabled": "Enabled"}}, with no "Rule"
aws s3api get-bucket-lifecycle-configuration --bucket "$WS"  # expire-test, -renders, -prepared, -imports, -downloads, abort-incomplete-uploads
aws s3api get-bucket-lifecycle-configuration --bucket "$BK"  # expire-exports, remove-expired-delete-markers
aws s3api get-bucket-cors --bucket "$WS"                     # POST from https://openfatture.com only
aws s3api get-bucket-versioning --bucket "$WS"               # empty output: versioning was never enabled
```

The `FiscalArchive` policy denies `s3:PutBucketObjectLockConfiguration` to everyone except CloudFormation's execution role (`cdk-hnb659fds-cfn-exec-role-<account>-eu-south-1`), so that a CloudFormation update of the bucket can never fail on it; for CloudFormation itself, the preflight is what keeps a rule out of the template.

Never add a default retention rule to `FiscalArchive`: it would lock test, unsent and rejected documents (SEC-10), and S3 applies it to uploads that send no lock headers, which the bucket policy cannot see. The preflight blocks it in a template, and the bucket policy denies the API call to every principal except CloudFormation's execution role. Never use compliance mode: nobody, not even the root user, can lift it, and the bucket policy denies any lock mode other than `GOVERNANCE`. `FiscalArchive` is not *conservazione a norma*: point users to the free Agenzia delle Entrate service. An export in `Backups` disappears about 91 days after it is written: 90 days as the current version, then 1 day as a noncurrent one. S3 applies lifecycle rules at midnight UTC and asynchronously, so the exact day can vary.

### Break-glass erasure

Governance retention can be lifted only where the law requires erasure of a locked object (roadmap §5.6). Since PR-24 it is also used where the terms or the DPA commit us to erasure on a written request: a user's early erasure of their fiscal originals (terms §11.4) or a customer's instruction for third-party data (DPA §11). The record names the request and its ground. The bucket policy lets only `openfatture-prod-fiscal-archive-break-glass` bypass a lock. That role trusts only the role `openfatture-prod-erasure-operator`, with a session name `erasure-<case>`, and **the operator role does not exist**. An administrator with `sts:AssumeRole` on `*` therefore cannot assume the break-glass role directly: reaching it takes an IAM write (creating the operator role, or editing the trust), which CloudTrail records. This account has no CloudTrail trail [R:aws-live-state R8], so the record is the 90-day event history only. An administrator can still change any IAM or bucket policy: the condition makes access deliberate and visible, not impossible. The infra test that scans for `sts:AssumeRole` grants covers the OpenFatture templates only, not the account's other IAM policies.

The break-glass role can list versions, read and shorten retention, clear a legal hold, bypass governance retention and delete objects and versions. It cannot read the content or use the key. Sessions last at most one hour. Only the owner runs this, one documented case at a time, from a terminal with administrator credentials (profile `<admin>` below):

1. **Record** the legal basis, the exact object keys and the person in the operator log. From PR-21 on, this record is an `AUD#` break-glass entry.
2. **Grant** temporary access: create the operator role for that one person.

   ```sh
   ACCOUNT=$(aws --profile <admin> sts get-caller-identity --query Account --output text)
   OPERATOR=openfatture-prod-erasure-operator
   BREAK_GLASS=arn:aws:iam::$ACCOUNT:role/openfatture-prod-fiscal-archive-break-glass
   aws --profile <admin> iam create-role --role-name "$OPERATOR" --max-session-duration 3600 \
     --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"<person ARN>"},"Action":"sts:AssumeRole"}]}'
   aws --profile <admin> iam put-role-policy --role-name "$OPERATOR" --policy-name assume-break-glass \
     --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"sts:AssumeRole\",\"Resource\":\"$BREAK_GLASS\"}]}"
   ```

3. **Erase.** The person configures a profile that chains their own profile, the operator role and the break-glass role, and checks the identity before any delete. `aws sts assume-role` alone only prints credentials: the commands after it would still run as the caller, and the bucket policy would deny the bypass.

   ```sh
   aws configure set profile.of-erasure-operator.role_arn "arn:aws:iam::$ACCOUNT:role/$OPERATOR"
   aws configure set profile.of-erasure-operator.source_profile <your profile>
   aws configure set profile.of-break-glass.role_arn "$BREAK_GLASS"
   aws configure set profile.of-break-glass.source_profile of-erasure-operator
   aws configure set profile.of-break-glass.role_session_name erasure-<case>
   aws configure set profile.of-break-glass.region eu-south-1
   aws --profile of-break-glass sts get-caller-identity   # Arn must end in assumed-role/openfatture-prod-fiscal-archive-break-glass/erasure-<case>
   ```

   For each key, list every version and delete marker of that exact key (`--prefix` also matches longer keys, so the query filters on `Key`), then delete each one with the bypass header. `$FA` is the bucket name found above with the administrator profile: the break-glass role cannot read CloudFormation.

   ```sh
   KEY='<key>'
   VERSIONS=$(aws --profile of-break-glass s3api list-object-versions --bucket "$FA" --prefix "$KEY" \
     --query "[Versions[?Key=='$KEY'].VersionId, DeleteMarkers[?Key=='$KEY'].VersionId][]" --output text)
   for VERSION in $VERSIONS; do
     aws --profile of-break-glass s3api delete-object --bucket "$FA" --key "$KEY" --version-id "$VERSION" --bypass-governance-retention
   done
   aws --profile of-break-glass s3api list-object-versions --bucket "$FA" --prefix "$KEY" --query "[Versions[?Key=='$KEY'], DeleteMarkers[?Key=='$KEY']][]"   # must print []
   ```

   The bucket policy lets only the break-glass role set a legal hold, so a version should never carry one. If a delete still fails because of one, clear it first: `aws --profile of-break-glass s3api put-object-legal-hold --bucket "$FA" --key "$KEY" --version-id "$VERSION" --legal-hold Status=OFF`.
4. **Revoke**: delete the operator role and the local profiles, then record the outcome in the operator log.

   ```sh
   aws --profile <admin> iam delete-role-policy --role-name "$OPERATOR" --policy-name assume-break-glass
   aws --profile <admin> iam delete-role --role-name "$OPERATOR"
   ```

   Then delete the `[profile of-erasure-operator]` and `[profile of-break-glass]` sections from `~/.aws/config`.

CloudTrail event history shows the `CreateRole`, `AssumeRole` and `DeleteRole` calls. Object-level deletes appear in CloudTrail only if S3 data events are enabled for the bucket, which is an account-level decision (roadmap §4.9).

### In italiano

Lo stack Data contiene un bucket per ogni classe di archiviazione. Tutti restano anche se lo stack viene eliminato (`Retain`), sono privati, accettano solo TLS e sono cifrati con la `DataKey`. Solo lo stack Data può dare a un bucket protetto una policy, un access point o delle notifiche. Un nuovo permesso dello stack App su `FiscalArchive` o sulla `DataKey` richiede il titolare ([regola 4](../docs/deployment.md#deploy-boundary)).

- **`Artifacts`** contiene solo il trust store SdI di TEST ed è congelato: una volta rilasciato, il preflight blocca ogni modifica al bucket e alla sua policy.
- **`Workspace`** non ha versioning. Le scadenze sono `test/` 90 giorni, `renders/` e `prepared/` 400 giorni, `imports/` 30 giorni e `downloads/` 7 giorni. Il CORS ammette solo `POST` da `https://<domainName>`, cioè `https://openfatture.com` in produzione. Un browser sull'host `*.cloudfront.net` riceve un errore CORS sugli upload, e senza dominio personalizzato non c'è alcuna regola CORS: la PR-42 deve reindirizzare l'host `cloudfront.net` al dominio, o mostrare un errore chiaro, prima di pubblicare l'interfaccia di upload.
- **`FiscalArchive`** ha l'Object Lock attivo dalla creazione, **senza retention predefinita**: chi scrive imposta la retention `GOVERNANCE` per singolo oggetto. La bucket policy vieta ogni altra modalità (anche `COMPLIANCE`, che nessuno potrebbe più togliere), i legal hold, una regola predefinita e la replica. Il preflight blocca una regola predefinita. `FiscalArchive` non è conservazione a norma.
- **`Backups`**: le versioni correnti scadono dopo 90 giorni e quelle non correnti un giorno dopo, quindi un export sparisce circa 91 giorni dopo la scrittura.

Dopo il deploy, verifica i bucket con i comandi in sola lettura qui sopra.

**Cancellazione di emergenza (break-glass).** Serve solo dove la legge impone di cancellare un oggetto bloccato e, dalla PR-24, dove i termini o il DPA ci impegnano a farlo su richiesta scritta: la cancellazione anticipata dei propri originali fiscali chiesta dall'utente (termini §11.4) o l'istruzione del cliente per i dati di terzi (DPA §11). Il registro indica la richiesta e il suo fondamento. Solo il ruolo `openfatture-prod-fiscal-archive-break-glass` può superare la retention. Il ruolo si può assumere solo dal ruolo `openfatture-prod-erasure-operator`, con una sessione `erasure-<caso>`, e il ruolo operatore normalmente non esiste. Un amministratore con `sts:AssumeRole` su `*` non può quindi assumerlo direttamente: deve prima fare una modifica IAM, che CloudTrail registra (solo nella cronologia eventi di 90 giorni, perché l'account non ha un trail). Un amministratore può comunque cambiare qualunque policy: la condizione rende l'accesso deliberato e visibile, non impossibile. Il test infra copre solo i template di OpenFatture. La procedura, eseguita solo dal titolare e un caso documentato alla volta, usa i comandi della sezione inglese:

1. **Registra** la base giuridica, le chiavi esatte degli oggetti e la persona nel registro operativo (dalla PR-21, una voce `AUD#` di tipo break-glass).
2. **Concedi** l'accesso temporaneo: crea il ruolo operatore per quella sola persona (`iam create-role` e `iam put-role-policy`).
3. **Cancella.** La persona configura un profilo che concatena il proprio profilo, il ruolo operatore e il ruolo break-glass, e verifica l'identità con `sts get-caller-identity` prima di cancellare. `aws sts assume-role` da solo stampa le credenziali ma non le usa: i comandi successivi girerebbero con l'identità di chi chiama e la bucket policy negherebbe il bypass. Per ogni chiave elenca tutte le versioni e i delete marker di quella chiave esatta (`--prefix` trova anche le chiavi più lunghe) e cancella ognuno con `--bypass-governance-retention`. Le sessioni durano al massimo un'ora. Se un legal hold blocca la cancellazione, toglilo prima con `put-object-legal-hold ... Status=OFF`.
4. **Revoca** il permesso: elimina il ruolo operatore e i profili locali, poi registra l'esito.

Le cancellazioni dei singoli oggetti compaiono in CloudTrail solo se gli eventi dati S3 sono attivi per il bucket, una scelta a livello di account (roadmap §4.9).

## Ledger table

`Ledger` is the retained DynamoDB table of every `/v1` record (single-table design, [ADR-0006](../docs/adr/0006-single-table-key-design.md), roadmap §4.5). Its `pk`/`sk` key schema never changes; indexes come one per deploy (GSI1 in PR-18, GSI2 in PR-26). Roadmap PR-14 changes it in place:

- **TTL** on the attribute `ttl` (epoch seconds): idempotency records (72 h), events and webhook deliveries (30 days), invitations (7 days) and PR-15's invite codes (30 days after their expiry) expire. DynamoDB deletes an expired item up to a few days later; the storage port hides it from reads at once. PR-24's acceptance records (`CONSENT#`) carry no `ttl` and never expire.
- **Stream** with view type `NEW_IMAGE` (ARCH-04): the PR-21 router needs only new images, so no old image of customer data leaves the table. The Data stack exports the stream ARN under the name an automatic cross-stack reference uses (`…:ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758`), so PR-21 needs no further Data deploy. Nothing reads the stream yet; records are kept 24 hours and cost nothing until read.
- **The API's grant** on the table is item reads, writes and transactions (`GetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem`) with the `DataKey` actions CDK used before: no `Scan`, no batch call, no stream read.
- **The cursor key.** The App stack creates the secret `openfatture/<stage>/cursor-hmac`, from which the API derives the keys that encrypt and sign `/v1` list cursors. Secrets Manager generates the value at creation, and only the API reads it (`CURSOR_HMAC_SECRET_ARN`): a resource policy denies `GetSecretValue` to every other principal, administrators included, unless they first change the policy. CloudTrail records such a change; a change made through a deploy is also flagged by the preflight (`fiscal-credential`, owner: any Secrets Manager resource, PR-19), while one made outside CloudFormation shows only in CloudTrail and as drift. Writing the value is not blocked, only forbidden by procedure: it would invalidate outstanding cursors, and whoever wrote it could read cursor contents (cursors still cannot leave the caller's partition).

**Deploy it alone.** DynamoDB accepts one TTL change per table per hour. If anything else in the same stack update failed after TTL was enabled, CloudFormation could not disable it again and the stack would stop in `UPDATE_ROLLBACK_FAILED` on the protected table. So the preflight blocks a TTL change that comes with any other resource change of its stack (outputs aside; a new stream on the same table is allowed when it has only its view type: a stream resource policy counts as another change), with a change to the template's Conditions, Mappings, Parameters or Transform, in a template with a Transform or an `Fn::Transform` (a macro reruns on every update), with a second table's TTL change, or with a renamed TTL attribute, and it blocks TTL or stream view settings of any table that are not literal values, since the comparison could not see their change (`ttl-alone`). Deploys run only from `origin/main`, so the order is: deploy every pending Data change from `main` (today PR-11's buckets); merge the TTL change only then, and no other Data change until it is deployed; plan and deploy the Data stack alone with `--stacks Data`; then the Identity stack (PR-14 changes the pre-sign-up trigger's code) and the App stack, both owner-approved. Merge the TTL change only when the owner can deploy the Data stack at once: until then every App and Identity deploy waits for it (`dependency-pending`), the still undeployed PR-15, PR-19, PR-20 and PR-24 included. "No other Data change" includes a dependency bump that changes the Data synth. The rule fails closed: any other resource-field change of the stack blocks it, even one DynamoDB would not act on. The new stream is the one exception, and a small risk remains with it: TTL, the stream and the export go out in one stack update, so if the stream or the export failed after TTL was enabled, the stack would stop in `UPDATE_ROLLBACK_FAILED`, recovered as follows (the export name is free today). Should the stack still end in `UPDATE_ROLLBACK_FAILED`, wait at least an hour after the TTL change and run `aws cloudformation continue-update-rollback --region eu-south-1 --stack-name Openfatture-prod-Data`, which can then disable TTL again. Skipping the table (`--resources-to-skip LedgerB7379752`) is the last resort: it leaves TTL and the stream on while the template says otherwise, and whether the next deploy converges is untested, so run `detect-stack-drift` and decide with the owner first.

**Backing out.** Do not revert the Data change in one commit: removing the stream and TTL together is itself blocked (`ttl-alone`), and deploys run only from `main`. Revert the App side only, and leave TTL and the stream on: the stream unused is harmless, and TTL only deletes items past their `ttl` (expired idempotency records, events, deliveries, invitations and invite codes), which the port already hides. If the Data change must go, it takes two PRs and two owner deploys: the stream and its export first, then TTL at least an hour later.

After the owner deploys the Data change, check it read-only. Expect `ENABLED` (or `ENABLING`, for up to an hour) and `ttl`; then `NEW_IMAGE`, `true` and `null` (no index before PR-18); then `ENABLED` for point-in-time recovery; then the same stream ARN twice, exported and actual:

```bash
export AWS_REGION=eu-south-1
TABLE=$(aws cloudformation describe-stacks --stack-name Openfatture-prod-Data --query "Stacks[0].Outputs[?ends_with(OutputKey,'RefLedgerB73797523D89D608')].OutputValue" --output text)
aws dynamodb describe-time-to-live --table-name "$TABLE" --query 'TimeToLiveDescription.[TimeToLiveStatus,AttributeName]'
aws dynamodb describe-table --table-name "$TABLE" --query 'Table.[StreamSpecification.StreamViewType,StreamSpecification.StreamEnabled,GlobalSecondaryIndexes]'
aws dynamodb describe-continuous-backups --table-name "$TABLE" --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus'
aws cloudformation list-exports --query "Exports[?Name=='Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758'].Value" --output text
aws dynamodb describe-table --table-name "$TABLE" --query 'Table.LatestStreamArn' --output text
```

**Indexes** (PR-18 GSI1, PR-26 GSI2). Each index is defined once, in `LEDGER_INDEXES` (`packages/storage`), which the storage port and DynamoDB Local use too; `LEDGER_GSIS` (`infra/src/ledger-indexes.ts`) lists the ones the table has, in creation order, and an infra test compares the synthesized table with both. GSI1 has string keys `gsi1pk`/`gsi1sk` and an `INCLUDE` projection of the list-view attributes plus `tenant` and `ttl` (roadmap §4.5, D-06); a list that shows more than the index projects reads each row back from the table ([ADR-0006](../docs/adr/0006-single-table-key-design.md)). A role gets `dynamodb:Query` on an index by name (`DataStack.grantIndexQuery`): the API on `<table>/index/gsi1` only. CDK's table grants would cover `<table>/index/*`, which would give the API GSI2's global work queues too, across every tenant; an infra test checks every policy of every stack for it. CloudFormation creates or deletes one index per table update and does not wait for it: the index stays `CREATING` while DynamoDB allocates and backfills it. Until it is `ACTIVE`, CloudFormation cannot update the table at all, DynamoDB takes no other index change, and a query on the index fails ([AWS::DynamoDB::Table](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-dynamodb-table.html), [online index operations](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.OnlineOps.html)). So an index PR deploys like this (`$INDEX` is the PR's index, `gsi1` for PR-18):

1. **Merge only when the owner can deploy the Data stack at once.** Deploys run from `origin/main`: from the merge to the Data deploy, every Data plan carries the index, and App and Identity plans are blocked (`dependency-pending`). Before the merge, the previous Data deploy is complete (`UPDATE_COMPLETE`) and every index is `ACTIVE`. For PR-18 that is PR-14's TTL and stream: while they are pending, the preflight blocks them and the index together (`ttl-alone`, `gsi-alone`).
2. Plan the Data stack alone, with the plan environment: `AWS_PROFILE=dlt OPENFATTURE_SDI_READINESS_FILE=… OPENFATTURE_ALARM_EMAIL=… npm run deploy:prod -- plan --stacks Data`. The diff shows `Ledger` with the new index and its two key attribute definitions, and nothing else. The preflight blocks a second index (`gsi-count`) and any other change in the same deploy (`gsi-alone`): another resource, another field of the table, or a change to the stack's Outputs, Conditions, Mappings, Parameters or Transform. The owner approves the saved diff and deploys it at a terminal: `npm run deploy:prod -- deploy --owner-approved <sha>`.
3. Wait, read-only, with the owner's credentials: `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts $INDEX` (default 60 minutes; `--timeout-minutes` 1-720). It waits until the stack is `UPDATE_COMPLETE` (or `CREATE_COMPLETE`, `IMPORT_COMPLETE`), the table and every index are `ACTIVE`, and the deployed template declares every index of the table. Then it runs a smoke query for a partition no key builder writes (`SMOKE#wait-gsi-active`) and expects 0 items. Exit 0: ready; 1: stop and ask the owner (a failed or rolled-back stack, an undeclared index, a failed smoke query); 2: usage; 3: timed out, re-run it.
4. Then the PR's App part, if it has one (PR-18: the API's grant on `gsi1`): plan `--stacks App` and deploy it. Before a deploy that adds a grant on an index, as before every Data deploy, the deploy tool checks that every index of the Data stack is `ACTIVE` and declared by its deployed template (`indexes-active`), and it refuses a plan while a stack it depends on is mid-update or failed (`stack-status`). The App part deploys with `--reviewed <sha>` only when the App plan holds nothing but the grant; with other App changes pending, it is the owner's (`--owner-approved <sha>`).

**If the index deploy rolls back**, CloudFormation leaves the half-created index on the table, and `wait-gsi-active` reports it as an index the deployed template does not declare. The owner, never an agent, deletes that index, and never one the deployed template declares, before planning again. DynamoDB accepts the deletion once the index is `ACTIVE`, or `CREATING` with `Backfilling` true, and refuses it while it allocates resources (`Backfilling` false); then wait until `describe-table` no longer lists it. If the stack is `UPDATE_ROLLBACK_FAILED` instead, stop: the owner reads the stack events and continues the rollback (`aws cloudformation continue-update-rollback`) before anything else.

```bash
INDEX=gsi1   # the index wait-gsi-active reports as undeclared
aws dynamodb describe-table --table-name "$TABLE" --query 'Table.GlobalSecondaryIndexes[].[IndexName,IndexStatus,Backfilling]'
aws dynamodb update-table --table-name "$TABLE" --global-secondary-index-updates "[{\"Delete\":{\"IndexName\":\"$INDEX\"}}]"
```

An index is never removed or changed to back a PR out: deleting one is a Data deploy of its own, and the preflight blocks an index whose keys or projection change (`gsi-modified`). Revert the App side only; an unused index costs only the storage and writes of the items that carry its keys.

*In italiano:* la PR-14 modifica la tabella `Ledger` senza sostituirla né toccarne le chiavi o gli indici: attiva il TTL sull'attributo `ttl` (scadono i record di idempotenza dopo 72 ore, eventi e consegne webhook dopo 30 giorni, inviti dopo 7 giorni e i codici di invito della PR-15 30 giorni dopo la loro scadenza; DynamoDB elimina un elemento scaduto anche giorni dopo, ma la porta lo nasconde subito; i record di accettazione della PR-24, `CONSENT#`, non hanno `ttl` e non scadono mai) e uno stream `NEW_IMAGE` (solo le immagini nuove, per il router della PR-21), ed esporta l'ARN dello stream con il nome che usa un riferimento automatico tra stack (`…:ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758`), così la PR-21 non richiede un altro deploy Data; lo stream conserva i record 24 ore e per ora nessuno lo legge. Gli indici arrivano dopo, uno per deploy (GSI1 con la PR-18, GSI2 con la PR-26). Il permesso dell'API sulla tabella si riduce a letture, scritture e transazioni, senza `Scan`, chiamate batch né lettura dello stream. Lo stack App crea il segreto `openfatture/<stage>/cursor-hmac`, generato da Secrets Manager e letto solo dall'API per cifrare e firmare i cursori degli elenchi: una resource policy nega `GetSecretValue` a ogni altro principal, amministratori compresi, salvo che la policy venga prima modificata. CloudTrail registra il cambio; se avviene con un deploy lo segnala anche il preflight (`fiscal-credential`, titolare: qualsiasi risorsa Secrets Manager, PR-19), se avviene fuori da CloudFormation resta solo in CloudTrail e come drift. Scriverne il valore non è bloccato, solo vietato dalla procedura: invaliderebbe i cursori in circolazione e chi l'ha scritto potrebbe leggerne il contenuto (i cursori restano comunque confinati alla partizione di chi chiama). DynamoDB accetta un cambio di TTL all'ora per tabella: se un'altra risorsa dello stesso aggiornamento fallisse dopo l'attivazione del TTL, lo stack si fermerebbe in `UPDATE_ROLLBACK_FAILED` sulla tabella protetta. Per questo il preflight blocca una modifica del TTL che arrivi con qualunque altra modifica di risorse del suo stack (gli output non contano; un nuovo stream sulla stessa tabella è ammesso se ha solo il tipo di vista: una policy di risorsa dello stream conta come altra modifica), con una modifica di Conditions, Mappings, Parameters o Transform del template, in un template con un Transform o un `Fn::Transform` (una macro si riesegue a ogni aggiornamento), con la modifica del TTL di una seconda tabella o con un attributo TTL rinominato, e blocca le impostazioni di TTL o di vista dello stream di qualunque tabella che non siano valori letterali, perché il confronto non ne vedrebbe la modifica (`ttl-alone`). I deploy partono solo da `origin/main`, quindi l'ordine è: distribuire da `main` ogni modifica Data in sospeso (oggi i bucket della PR-11); solo allora integrare la modifica del TTL, e nessun'altra modifica Data finché quella modifica del TTL non è distribuita; pianificare e distribuire lo stack Data da solo con `--stacks Data`; poi lo stack Identity (la PR-14 cambia il codice del trigger di pre-sign-up) e lo stack App, entrambi con l'approvazione del titolare. La modifica del TTL va integrata solo quando il titolare può distribuire subito lo stack Data: fino ad allora ogni deploy App e Identity resta in attesa (`dependency-pending`), compresi quelli ancora da fare delle PR-15, PR-19, PR-20 e PR-24. Conta come modifica Data anche l'aggiornamento di una dipendenza che cambia il synth dello stack Data. La regola è prudente: blocca qualunque altra modifica dei campi di una risorsa dello stack, anche se DynamoDB non dovrebbe fare nulla. L'unica eccezione è il nuovo stream, con un piccolo rischio residuo: TTL, stream ed export partono nello stesso aggiornamento, quindi se stream o export fallissero dopo l'attivazione del TTL lo stack finirebbe in `UPDATE_ROLLBACK_FAILED`, da risolvere come segue (oggi il nome dell'export è libero). Se lo stack finisse comunque in `UPDATE_ROLLBACK_FAILED`, attendi almeno un'ora dalla modifica del TTL ed esegui `aws cloudformation continue-update-rollback --region eu-south-1 --stack-name Openfatture-prod-Data`, che a quel punto può disattivare il TTL. Saltare la tabella (`--resources-to-skip LedgerB7379752`) è l'ultima risorsa: lascia attivi TTL e stream mentre il template dice altro, e non è provato che il deploy successivo converga, quindi esegui prima `detect-stack-drift` e decidi con il titolare. **Per tornare indietro** non si annulla la modifica Data in un solo commit: togliere insieme stream e TTL è a sua volta bloccato (`ttl-alone`) e i deploy partono solo da `main`. Si annulla solo la parte App e si lasciano TTL e stream: lo stream inutilizzato è innocuo e il TTL cancella solo elementi oltre il loro `ttl` (record di idempotenza, eventi, consegne, inviti e codici di invito scaduti), che la porta già nasconde; se la modifica Data deve sparire servono due PR e due deploy del titolare, prima stream ed export, poi il TTL almeno un'ora dopo. Dopo il deploy del titolare, verifica con i comandi in sola lettura qui sopra: TTL `ENABLED` (o `ENABLING` per al massimo un'ora) su `ttl`, stream `NEW_IMAGE`, `true` e `null`, point-in-time recovery `ENABLED`, e lo stesso ARN dello stream esportato e reale.

*Indici, in italiano:* ogni indice è definito una sola volta in `LEDGER_INDEXES` (`packages/storage`), usato anche dalla porta e da DynamoDB Local; `LEDGER_GSIS` (`infra/src/ledger-indexes.ts`) elenca quelli presenti nella tabella, nell'ordine di creazione, e un test dell'infrastruttura confronta la tabella sintetizzata con entrambi. GSI1 (PR-18) ha chiavi stringa `gsi1pk`/`gsi1sk` e una proiezione `INCLUDE` degli attributi degli elenchi più `tenant` e `ttl` (§4.5, D-06); un elenco che mostra più di quanto l'indice proietta rilegge ogni riga dalla tabella (ADR-0006). Un ruolo riceve `dynamodb:Query` su un indice per nome (`DataStack.grantIndexQuery`): l'API solo su `<tabella>/index/gsi1`, mai su `index/*`, che le darebbe anche le code globali di GSI2, le cui partizioni raccolgono elementi di tutti i tenant; un test dell'infrastruttura lo verifica su ogni policy di ogni stack. CloudFormation crea o cancella un indice per aggiornamento e non lo aspetta: l'indice resta `CREATING` mentre DynamoDB alloca le risorse e lo popola. Finché non è `ACTIVE`, CloudFormation non può aggiornare la tabella, DynamoDB non accetta altre modifiche di indici e una query sull'indice fallisce. Quindi (`$INDEX` è l'indice della PR, `gsi1` per la PR-18): (1) **si integra solo quando il titolare può distribuire subito lo stack Data**: i deploy partono da `origin/main`, e dall'integrazione al deploy Data ogni piano Data contiene l'indice e i piani App e Identity sono bloccati (`dependency-pending`); prima dell'integrazione il deploy Data precedente è completo (`UPDATE_COMPLETE`) e ogni indice è `ACTIVE` (per la PR-18, il TTL e lo stream della PR-14: finché sono in sospeso il preflight blocca loro e l'indice insieme, `ttl-alone`, `gsi-alone`); (2) il titolare pianifica lo stack Data da solo, con le variabili del piano (`AWS_PROFILE=dlt OPENFATTURE_SDI_READINESS_FILE=… OPENFATTURE_ALARM_EMAIL=… npm run deploy:prod -- plan --stacks Data`): il diff mostra solo `Ledger` con il nuovo indice e le due definizioni di attributi delle sue chiavi, e il preflight blocca un secondo indice (`gsi-count`) e qualunque altra modifica nello stesso deploy (`gsi-alone`: un'altra risorsa, un altro campo della tabella, una modifica di Outputs, Conditions, Mappings, Parameters o Transform dello stack); approva il diff salvato e lo distribuisce da un terminale (`npm run deploy:prod -- deploy --owner-approved <sha>`); (3) `AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts $INDEX`, in sola lettura con le credenziali del titolare (60 minuti di default, `--timeout-minutes` da 1 a 720), attende che lo stack sia `UPDATE_COMPLETE` (o `CREATE_COMPLETE`, `IMPORT_COMPLETE`), che la tabella e ogni indice siano `ACTIVE` e che il template distribuito dichiari ogni indice della tabella, poi esegue una query di prova su una partizione che nessuna chiave usa (`SMOKE#wait-gsi-active`) e si aspetta 0 elementi; esce con 0 se è pronto, 1 se bisogna fermarsi e chiedere al titolare (stack fallito o tornato indietro, indice non dichiarato, query di prova fallita), 2 per un errore negli argomenti, 3 se il tempo è scaduto (si rilancia); (4) poi la parte App della PR, se c'è (per la PR-18 il permesso dell'API su `gsi1`): si pianifica `--stacks App` e la si distribuisce. Prima di un deploy che aggiunge un permesso su un indice, come prima di ogni deploy Data, lo strumento di deploy verifica che ogni indice dello stack Data sia `ACTIVE` e dichiarato dal template distribuito (`indexes-active`) e rifiuta il piano se uno stack da cui dipende è in aggiornamento o fallito (`stack-status`); la parte App si distribuisce con `--reviewed <sha>` solo se il piano App contiene soltanto il permesso, altrimenti spetta al titolare (`--owner-approved <sha>`). **Se il deploy Data viene annullato (rollback) mentre aggiunge l'indice**, CloudFormation lascia l'indice creato a metà e `wait-gsi-active` lo segnala come indice non dichiarato dal template distribuito: il titolare, mai un agente, cancella quell'indice, mai uno dichiarato dal template, con i comandi qui sopra prima di pianificare di nuovo; DynamoDB accetta la cancellazione quando l'indice è `ACTIVE` o `CREATING` con `Backfilling` vero, non mentre alloca le risorse (`Backfilling` falso), e poi si attende che `describe-table` non lo elenchi più. Se invece lo stack è `UPDATE_ROLLBACK_FAILED`, ci si ferma: il titolare legge gli eventi dello stack e completa il rollback (`aws cloudformation continue-update-rollback`) prima di ogni altra cosa. Per annullare una PR si annulla solo la parte App: un indice non si cambia (`gsi-modified`), toglierlo è un deploy Data a sé, e uno inutilizzato costa solo lo spazio e le scritture degli elementi che ne portano le chiavi.

## Alarms and expiry monitor

All OpenFatture alarms of a stage notify one SNS topic with a fixed name, `openfatture-<stage>-alarms` (output `AlarmTopicArn`). Its e-mail subscription comes from `OPENFATTURE_ALARM_EMAIL`, which `npm run deploy:prod` requires, so a production deploy can never drop it; the address is never committed and saved diffs show `<OPENFATTURE_ALARM_EMAIL>`. A dev or self-hosted synthesis without `-c alarmEmail=…` creates the topic without a subscription and prints an info that alarms reach nobody.

**Confirm the subscription with authentication, after the first deploy and after changing the address.** Do **not** click **Confirm subscription** in the e-mail from AWS Notifications: a subscription confirmed by the link can be removed by anyone who clicks the unsubscribe link in any later alarm e-mail (a forwarded e-mail, or a mail gateway that follows links), with no sign-in. Copy the link instead, take its `Token` parameter and confirm with credentials, so that only an authenticated SNS call can unsubscribe:

```sh
aws sns confirm-subscription --profile dlt --region eu-south-1 --topic-arn <AlarmTopicArn> \
  --token <Token from the confirmation link> --authenticate-on-unsubscribe true
aws sns list-subscriptions-by-topic --profile dlt --region eu-south-1 --topic-arn <AlarmTopicArn>   # an ARN, not PendingConfirmation
aws sns get-subscription-attributes --profile dlt --region eu-south-1 --subscription-arn <SubscriptionArn> \
  --query Attributes.ConfirmationWasAuthenticated   # "true"
```

Until it is confirmed nothing is delivered. The token expires after three days; a later deploy that changes the address sends a new one. If the link was clicked by mistake (`ConfirmationWasAuthenticated` is `false`), unsubscribe that subscription and redeploy, or change the address, to get a new token. The daily ops run checks the topic too: while the stage has an address and no subscription is confirmed (pending, unsubscribed or deleted), the run fails and `OpsErrors` turns to ALARM, visible in the CloudWatch console even when no e-mail can arrive. Repeat the `list-subscriptions-by-topic` check after every deploy.

| Alarm | Fires when | First action |
| --- | --- | --- |
| `ApiErrors` | ≥ 5 API Lambda errors in 5 minutes | Read the `ApiLogs` log group |
| `HttpServerErrors` | ≥ 5 HTTP API 5xx in 5 minutes | Read `AccessLogs`, then `ApiLogs` |
| `ApiThrottles` (`openfatture-<stage>-api-throttles`) | the API reached its reserved concurrency (60) | Read `AccessLogs` for a request flood; raise the reservation only with the Σ ≤ 150 rule below |
| `OutboxDeadLetters` | a message is in the outbox dead-letter queue | Inspect it in the SQS console; no consumer exists yet |
| `OpsErrors` (`openfatture-<stage>-ops-errors`) | a daily ops run failed: a certificate, Cost Explorer or the topic subscriptions could not be read or are wrong | Read the `OpsLogs` log group: the report lists every failed check |
| `OpsMissedRun` (`openfatture-<stage>-ops-missed-run`) | the ops Lambda has not run for 25 hours, so expiry notices and the budget are stalled | Check that the `OpsDaily` EventBridge rule is enabled and that the function still has its reserved concurrency |
| `CostMonthToDate` (`openfatture-<stage>-cost-month-to-date`) | month-to-date cost reached 80% of the monthly budget (100 USD) | Open Cost Explorer filtered on `Application=openfatture` and `Environment=<stage>` |
| `CostForecast` (`openfatture-<stage>-cost-forecast`) | the month's forecast cost reaches the budget | Same as above |
| `FatturapaWorkerErrors` (`openfatture-<stage>-fatturapa-worker-errors`) | ≥ 5 fatturapa worker failures in 5 minutes (a crash, the 25 s timeout, memory) | Read `FatturapaWorkerLogs`: it names the error type only, never the document |
| `FatturapaWorkerThrottles` (`openfatture-<stage>-fatturapa-worker-throttles`) | the worker reached its reserved concurrency (20) and `/v1/fatturapa/*` answers `503` | Read `ApiV1AccessLogs` for a request flood |

Each alarm also notifies when it returns to OK. CloudWatch formats alarm e-mails in English; each alarm's description says what happened and where to look in Italian and English, and the expiry notices below are bilingual too. `OpsMissedRun` is in ALARM right after its first deploy, until the ops Lambda first runs: invoke the dry run below to clear it.

**Expiry monitor.** The ops Lambda (output `OpsFunctionName`, reserved concurrency 2) runs every day at 06:00 UTC. It reads ACM `DescribeCertificate` for the CloudFront certificate (`certificateArn`, us-east-1) and the imported SdI TEST server certificate (`sdiServerCertificateArn`, eu-south-1), and the `notAfter` of each SdI TEST peer pin from the profile key `sdiTestPeerNotAfter` (`<sha256>=<YYYY-MM-DDTHH:MM:SSZ>`, comma-separated; the fingerprint may be the colon-separated hex that `openssl x509 -fingerprint -sha256` prints; a pin is not an ACM certificate, so its date is public metadata) and from the optional `@<notAfter>` of the [pin list](SDI-TEST-GATEWAY.md#the-peer-pin-list) entries, which must agree with it. Days are counted on UTC calendar dates from the scheduled run's date, so the hour a run starts never skips a day. It publishes one notice to the topic at 30 days, a weekly reminder until 7 days (30, 23, 16, 9), then daily from 7 days, on the expiry day and after expiry. A certificate that is not `ISSUED` is critical whatever its date and its status is in the subject; a certificate it cannot read fails the run and fires `OpsErrors`, and a run that never happens fires `OpsMissedRun`. Its role can only call `DescribeCertificate` on those two ARNs, the three Cost Explorer reads, and `sns:Publish` and `sns:ListSubscriptionsByTopic` on the topic. When you rotate a pin (`infra/SDI-TEST-GATEWAY.md`), update `sdiTestPeerNotAfter` in the same profile change: synthesis fails when a date names a pin that is not configured, or when a configured pin has no date (the error names the pin).

The Lambda accepts exactly three payloads; anything else, such as `{"dryRun":"true"}` or a `now` without `dryRun`, is rejected before any check runs and nothing is published:

| Payload | Effect |
| --- | --- |
| the EventBridge `Scheduled Event` | the daily run, dated by the event's scheduled `time` |
| `{"dryRun":true}`, optionally with `"now":"2026-11-30T06:00:00Z"` | reports only: no notice, no metric, never fails; `now` simulates another day |
| `{"run":true}` | a real run now, for example after fixing what made `OpsErrors` fire |

```sh
aws lambda invoke --profile dlt --region eu-south-1 --function-name <OpsFunctionName> \
  --cli-binary-format raw-in-base64-out --payload '{"dryRun":true,"now":"2026-11-30T06:00:00Z"}' report.json
```

With the current profile the report lists `SdI TEST peer pin db2b0ae3022a`, `notAfter` `2029-12-02T16:08:18Z`, `daysLeft` `1098`, `level` `ok`, and `errors` lists anything a real run would fail on. `infra/test/operations.test.ts` runs the same dry run offline against the synthesized production template.

**Cost budget.** CloudFormation offers no `AWS::Budgets::Budget` in eu-south-1, so the ops Lambda reads Cost Explorer once a day (`GetCostAndUsage` month to date and `GetCostForecast` to the month end) and emits `CostMonthToDateUsd` and `CostForecastUsd` in the `OpenFatture` namespace, with a `Stage` dimension. The filter is `Application=openfatture` **and** `Environment=<stage>` (tags every stack carries) **and** this deployment account (`LINKED_ACCOUNT`), so neither member accounts of an Organizations management account nor another stage in the same account are counted. The two Cost alarms compare the metrics with the budget. The three Cost Explorer requests cost about 0.03 USD a day. **One console action is required:** activate `Application` and `Environment` as user-defined cost allocation tags (Billing and Cost Management → Cost allocation tags). The daily run checks their status (`ListCostAllocationTags`) and fails, firing `OpsErrors`, while either is inactive, because Cost Explorer then reports 0. For about 24 hours after activation Cost Explorer still reports 0, which no check can detect. A forecast that fails for any reason other than too little history also fails the run. The budget (100 USD) is a code constant (`DEFAULT_MONTHLY_BUDGET_USD`).

**Reserved concurrency** (SEC-05): the API has 60, the fatturapa worker 20, the ops Lambda 2 and the two `UsersV2` triggers 5 together (pre-sign-up 3, custom message 2). `infra/test/operations.test.ts` fails if the reservations of all OpenFatture functions, summed per stack and function, exceed 150 of the account's 400 (plan §4.9), or if a function other than CDK's two deploy-time providers has none.

**Log retention.** The web asset deployer and the ops Lambda write to stack-owned log groups with 30-day retention, encrypted with the data key. The asset deployer's earlier `/aws/lambda/…CustomCDKBucketDeployment…` group (never expires) receives no new events; deleting it, or setting its retention, is an optional owner action outside CloudFormation.

**Check after a deploy:**

```sh
curl -sI https://openfatture.com/ | grep -iE 'cache-control|permissions-policy|cross-origin-opener-policy'   # no-cache
ASSET=$(curl -s https://openfatture.com/ | grep -oE '/assets/[^"]+\.js' | head -1)
curl -sI "https://openfatture.com$ASSET" | grep -iE 'x-cache|cache-control'   # first request: Miss from cloudfront
curl -sI "https://openfatture.com$ASSET" | grep -iE 'x-cache|cache-control'   # second: Hit from cloudfront, immutable
curl -sI https://openfatture.com/assets/missing.js | grep -iE 'HTTP/|cache-control'   # an error: never immutable
```

**Riepilogo in italiano.** Tutti gli allarmi di uno stage notificano un solo topic SNS dal nome fisso `openfatture-<stage>-alarms` (output `AlarmTopicArn`). L'indirizzo e-mail arriva da `OPENFATTURE_ALARM_EMAIL`, obbligatoria per `npm run deploy:prod` e mai salvata nel repository; per uno stage dev o self-hosted passa `-c alarmEmail=…` con lo stesso valore a synth, diff e deploy, altrimenti il topic non ha destinatari (la sintesi lo segnala con un messaggio info).

*Conferma della sottoscrizione.* Dopo il primo deploy, e dopo ogni cambio di indirizzo, **non** cliccare **Confirm subscription** nell'e-mail di AWS: una sottoscrizione confermata dal link può essere cancellata da chiunque clicchi il link di disiscrizione in un qualsiasi allarme successivo (un inoltro, o un filtro antispam che segue i link), senza autenticazione. Copia il link, prendi il parametro `Token` e conferma con le credenziali, così solo una chiamata SNS autenticata può disiscrivere: `aws sns confirm-subscription --topic-arn <AlarmTopicArn> --token <Token> --authenticate-on-unsubscribe true`. Verifica con `aws sns list-subscriptions-by-topic --topic-arn <AlarmTopicArn>` (deve comparire un ARN, non `PendingConfirmation`) e con `aws sns get-subscription-attributes --subscription-arn <SubscriptionArn>` (`ConfirmationWasAuthenticated` deve essere `true`). Fino alla conferma non arriva nulla; il token scade dopo tre giorni. Ripeti il controllo dopo ogni deploy. Anche la Lambda ops lo controlla ogni giorno: se lo stage ha un indirizzo ma nessuna sottoscrizione confermata, il controllo fallisce e `OpsErrors` passa in ALARM, visibile nella console CloudWatch anche quando nessuna e-mail può arrivare.

| Allarme | Quando scatta | Prima azione |
| --- | --- | --- |
| `ApiErrors` | ≥ 5 errori della Lambda API in 5 minuti | Leggi il log group `ApiLogs` |
| `HttpServerErrors` | ≥ 5 risposte 5xx dell'API HTTP in 5 minuti | Leggi `AccessLogs`, poi `ApiLogs` |
| `ApiThrottles` | l'API ha raggiunto la concorrenza riservata (60) | Cerca un picco di richieste in `AccessLogs`; alza la riserva solo rispettando la somma ≤ 150 |
| `OutboxDeadLetters` | c'è un messaggio nella dead-letter queue dell'outbox | Ispezionalo dalla console SQS; non esiste ancora un consumer |
| `OpsErrors` | un controllo ops giornaliero è fallito: certificato, Cost Explorer o sottoscrizioni del topic illeggibili o non validi | Leggi il log group `OpsLogs`: il rapporto elenca ogni controllo fallito |
| `OpsMissedRun` | la Lambda ops non gira da 25 ore: avvisi di scadenza e budget sono fermi | Controlla che la regola EventBridge `OpsDaily` sia abilitata e che la funzione abbia la sua concorrenza riservata |
| `CostMonthToDate` | il costo del mese ha raggiunto l'80% del budget mensile di 100 USD | Apri Cost Explorer filtrato su `Application=openfatture` e `Environment=<stage>` |
| `CostForecast` | la previsione del mese raggiunge il budget di 100 USD | Come sopra |

Ogni allarme notifica anche il ritorno a OK. Subito dopo il primo deploy `OpsMissedRun` è in ALARM finché la Lambda ops non gira: esegui il dry run per azzerarlo.

*Scadenze.* La Lambda ops gira ogni giorno alle 06:00 UTC: controlla in ACM il certificato CloudFront (us-east-1) e il certificato importato del server SdI TEST (eu-south-1), e la data `notAfter` di ogni pin SdI TEST dalla chiave `sdiTestPeerNotAfter` del profilo (l'impronta può essere l'esadecimale con i due punti stampato da `openssl x509 -fingerprint -sha256`) e dal suffisso facoltativo `@<notAfter>` delle voci della [lista dei pin](SDI-TEST-GATEWAY.md#the-peer-pin-list), che deve coincidere. I giorni si contano sulle date di calendario UTC. Invia un avviso bilingue a 30 giorni, un promemoria settimanale fino a 7 giorni (30, 23, 16, 9) e poi uno al giorno, anche il giorno della scadenza e dopo. Un certificato non `ISSUED` è critico qualunque sia la data; un certificato illeggibile fa fallire il controllo e scattare `OpsErrors`. Quando ruoti un pin, aggiorna `sdiTestPeerNotAfter` nella stessa modifica del profilo: la sintesi fallisce, e nomina il pin, se un pin non ha la data. La Lambda accetta solo tre payload: l'evento pianificato di EventBridge, `{"dryRun":true}` (con `"now"` facoltativo; mostra il rapporto senza inviare nulla) e `{"run":true}` (un controllo reale, per esempio dopo aver corretto la causa di `OpsErrors`). Qualsiasi altro payload, per esempio `{"dryRun":"true"}`, viene rifiutato senza inviare nulla.

*Budget.* CloudFormation non offre `AWS::Budgets::Budget` in eu-south-1, quindi il budget mensile (100 USD) è controllato con Cost Explorer sui tag `Application=openfatture` e `Environment=<stage>` e sul solo account di deploy, così non vengono contati gli account membri dell'organizzazione né un altro stage. Gli allarmi scattano quando il costo del mese raggiunge l'80% del budget di 100 USD e quando la previsione del mese lo raggiunge. Serve un'azione da console: attivare `Application` ed `Environment` come tag di allocazione dei costi. Finché uno dei due non è attivo Cost Explorer riporta 0 e il controllo giornaliero fallisce con `OpsErrors`; per circa 24 ore dopo l'attivazione Cost Explorer riporta ancora 0, e nessun controllo può accorgersene.

*Altro.* Concorrenza riservata: API 60, ops 2, i trigger Cognito 5 (pre-sign-up 3, custom message 2), somma ≤ 150 su tutte le funzioni di tutti gli stack. Tutti gli oggetti web sono caricati con `no-cache`; i file con hash in `/assets/*` sono in cache sull'edge per un anno e solo le risposte riuscite arrivano ai browser come `immutable`, mai un errore. Dopo ogni deploy esegui i controlli `curl -I` qui sopra: la seconda richiesta di un file `/assets/*.js` deve mostrare `Hit from cloudfront` e `immutable`. La guida completa in italiano arriva con PR-59.

## Single-company self-hosting

Multi-company mode is enabled by default. To deploy an instance restricted to one company, supply a strict boolean feature flag and the same company ID used when provisioning membership:

```sh
cd infra
AWS_PROFILE=dlt npm run synth -- -c stage=dev -c alarmEmail=you@example.com -c multiTenant=false -c selfHostedCompanyId=my-company
AWS_PROFILE=dlt npm run diff -- -c stage=dev -c alarmEmail=you@example.com -c multiTenant=false -c selfHostedCompanyId=my-company
AWS_PROFILE=dlt npm run deploy -- -c stage=dev -c alarmEmail=you@example.com -c multiTenant=false -c selfHostedCompanyId=my-company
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

After the existing resources are ready, set their identifiers in task-specific shell variables and pass the same values to review and deployment. The example deploys a self-hosted `dev` stage in your own account; replace the placeholders with your identifiers:

```sh
cd infra
OPENFATTURE_DOMAIN=app.example.it
OPENFATTURE_ZONE_ID=Z_REPLACE_WITH_EXISTING_ZONE_ID
OPENFATTURE_CERTIFICATE_ARN=arn:aws:acm:us-east-1:ACCOUNT_ID:certificate/CERTIFICATE_ID

AWS_PROFILE=your-profile npm run synth -- -c stage=dev -c alarmEmail=you@example.com \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
AWS_PROFILE=your-profile npm run diff -- -c stage=dev -c alarmEmail=you@example.com \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
AWS_PROFILE=your-profile npm run deploy -- -c stage=dev -c alarmEmail=you@example.com \
  -c domainName="$OPENFATTURE_DOMAIN" -c hostedZoneId="$OPENFATTURE_ZONE_ID" \
  -c certificateArn="$OPENFATTURE_CERTIFICATE_ARN"
```

For the public `openfatture.com` deployment the domain trio lives in [`infra/deploy/prod.context.json`](deploy/prod.context.json). A change to it is a domain-context change: commit it to the profile, plan with `npm run deploy:prod`, and the owner deploys with `--owner-approved <sha> --allow-domain-change`.

The distribution adds the hostname and its ACM certificate, then creates Route 53 A and AAAA alias records pointing to the distribution. The stack also creates `api.<domainName>` for the [public `/v1` API](#public-v1-api): a regional certificate it validates by DNS in the same zone, a regional custom domain and an A alias record. `WebUrl` and the generated frontend configuration use the custom HTTPS origin. API CORS and Cognito callback/logout allowlists include both that origin and the distribution hostname. `CloudFrontUrl` additionally exposes the generated distribution URL when custom DNS is enabled.

A viewer-request CloudFront Function redirects requests arriving on the distribution hostname to the custom HTTPS origin before the SPA loads, preserving the path and query parameters. This ensures sign-in begins and ends on the same origin, where the browser stores its PKCE state. Canonical extensionless routes then receive the normal SPA rewrite. Use the custom URL after deployment and allow time for DNS and CloudFront propagation. Removing all three context values together restores the distribution URL and removes the stack-owned aliases; retaining imported domain registration, hosted zone, and certificate remains the operator's responsibility.

References: [CloudFront certificate region requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html), [Route 53 aliases to CloudFront](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-to-cloudfront-distribution.html), [CloudFront query string event format](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html).
