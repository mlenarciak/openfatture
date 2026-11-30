# ADR-0027: Narrow the DataKey log-group condition by name pattern

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** none of D-01…D-26. It records how roadmap §4.6 ("Secrets and keys", `docs/roadmap.md`, added by PR-01) narrows the key policy. The operator-facing rule is in [infra/README.md § Operations and limits](../../infra/README.md#operations-and-limits).
- **Review findings:** ARCH-08
- **Roadmap items:** PR-05

## Context

The `DataKey` KMS key lives in `Openfatture-<stage>-Data`. It encrypts the Ledger table, the Artifacts bucket, the outbox queues and the log groups of the App stack: `ApiLogs` (the API Lambda), `AccessLogs` (the HTTP API stage) and, since PR-04, `OpsLogs` (the daily ops Lambda) and `WebDeploymentLogs` (the web-asset deployer). For CloudWatch Logs to use the key, the key policy has a statement for the `logs.<region>.amazonaws.com` service principal. Its condition on `kms:EncryptionContext:aws:logs:arn` says which log groups may use the key.

The deployed condition is `ArnLike` on `log-group:*`, so any log group in the account and Region may use the key. Three ways to narrow it were considered:

- **The log-group ARNs.** The key policy would reference App resources from the Data stack. The App stack already imports from Data, so this is a cross-stack cycle.
- **Fixed log-group names.** A new `LogGroupName` replaces a log group. `ApiLogs` and `AccessLogs` are retained, so the old groups would be orphaned and the history split.
- **A name pattern.** CloudFormation generates physical names as `<stack name>-<logical ID>-<random suffix>`, and every stack is named `Openfatture-<stage>-<Role>`. So every generated log-group name, and every implicit Lambda group `/aws/lambda/<generated function name>`, starts with `Openfatture-<stage>-`. The pattern needs no reference and no rename, and it covers the Lambdas that later PRs add (router, deliverer, worker, ingest, scheduler, triggers).

## Decision

1. The CloudWatch Logs statement of the `DataKey` policy keeps its principal, its actions and `Resource: *`. Its condition becomes `ArnLike` on two log-group ARNs in the stack's account and Region, with these name parts:
   - `log-group:Openfatture-<stage>-*`
   - `log-group:/aws/lambda/Openfatture-<stage>-*`
2. The statement is defined next to the key, in `infra/src/data-stack.ts`. The patterns come from one function, `dataKeyLogGroupNamePatterns` in `infra/src/log-groups.ts`. Before this change, App stack code added the statement to the Data key. The synthesized Data template keeps the statement in the same place, and this change adds no App or SdiTest template change.
3. Log groups and Lambda functions keep the names that CloudFormation generates. A resource that needs an explicit name gives it the `Openfatture-<stage>-` prefix (or `/aws/lambda/Openfatture-<stage>-` for a Lambda group).
4. The pattern holds only while the stacks carry the prefix. `DataStack` and `ApplicationStack` therefore fail at synth time when their stack name does not start with `Openfatture-<stage>-`, and `ApplicationStack` fails when its Data stack has another stage.
5. `infra/test/log-groups.test.ts` synthesizes the `prod` profile and the `dev` stage. It lists every log group of every stack:
   - each `AWS::Logs::LogGroup`;
   - each property that names a log group (Lambda `LoggingConfig`, ECS `awslogs-group` and ECS Exec `CloudWatchLogGroupName`, `LogGroupName`/`LogGroupArn` of log retention and filters, CodeBuild `CloudWatchLogs.GroupName`);
   - any other property value that is, or resolves to, a log-group ARN, such as the HTTP API `AccessLogSettings.DestinationArn` or a flow-log `LogDestination` (policy documents are skipped: they grant on log groups, they do not write to them);
   - the implicit group of each Lambda function.

   It checks each one against the synthesized key policy with IAM `ArnLike` semantics. It pins the whole key policy: the account root statement and the one CloudWatch Logs statement, with effect, principal, actions, resource and condition. A second statement that reaches CloudWatch Logs (a `logs.` principal, a public principal, or a `kms:ViaService` condition) fails the test. Mutation cases show that a log group or function named outside the pattern, or a log-group ARN of another account, is refused.
6. The deploy tooling checks the live consumers of the key. When a plan changes the policy of a deployed KMS key, the preflight adds a `key-log-groups` gate. Before `cdk deploy`, `npm run deploy:prod -- deploy` lists the log groups whose `kmsKeyId` is that key (`logs describe-log-groups`, metadata only). It refuses the deploy when the new policy would refuse any of them, whichever stack (or none) owns the group.

## Consequences

- The CloudFormation diff of the Data stack is one in-place update of the `DataKey` key policy: the condition values change. Nothing is replaced and no export changes. The deploy preflight classifies it as a Data change that the owner approves from the saved diff.
- `ApiLogs` and `AccessLogs` keep their names and their key, and they still match the pattern. So do `OpsLogs` and `WebDeploymentLogs`, which PR-04 added with generated names. The receiver log group of the SdI TEST stack also matches the pattern, but it is not encrypted with the `DataKey`. The SdiTest stack keeps its own `InboxKey` for its inbox.
- Before this change any log group in the account and Region could be associated with the key. The account is shared with other workloads (live-state inventory of 2026-11-30, account context). A group outside the pattern that uses the key would stop ingesting, and its events would become unreadable. The `key-log-groups` gate and the pre-approval check below stop the deploy in that case.
- The pattern is a naming convention, not proof of ownership. Anyone allowed to create a log group named `Openfatture-<stage>-…` in the account, and to associate the key with it, can still use the key for that log group. IAM permissions on CloudWatch Logs stay the real boundary (see ADR-0001 on the account placement).
- CloudFormation shortens long generated names by cutting the logical ID and keeping the stack name (production shows `Openfatture-prod-SdiTest-CustomVpcRestrictDefaultS…`). The stack names are short, and the test models this shortening.
- **Rollback.** Deploys run only through `npm run deploy:prod`, from `origin/main` (plan §8.0), so going back to the previous commit is not a deploy. The rollback is a revert:
  1. On a branch from `origin/main`, revert the PR-05 merge commit (`git revert <merge commit>`). If later commits build on it, change only the condition back to `log-group:*` in `infra/src/data-stack.ts`.
  2. Open the PR. Plan §8.0 has no emergency exception, so the PR needs green CI and a review. It restores a reviewed state, so the review is short.
  3. After the merge, on the updated `main`, run `npm run deploy:prod -- plan --stacks Data`. Check that `diff.txt` shows only the `DataKey` condition going back to `log-group:*`.
  4. The owner runs `npm run deploy:prod -- deploy --owner-approved <sha256 of diff.txt>`, then repeats the verification below.

  Until this deploy completes, `ApiLogs` and `AccessLogs` take no new events (the API keeps serving), and their stored events cannot be read. Nothing is deleted: the stored events become readable again after the rollback.

### Before the owner approves

1. Plan the Data stack only: `npm run deploy:prod -- plan --stacks Data`. Data depends on no other stack, so the plan does not need App or SdiTest to be current. A full plan would also show the App and SdiTest changes merged since the last deploy: the API code of PR-03, and the SdiTest image fingerprint, which changes with most commits (see [infra/README.md](../../infra/README.md#production-deploy-profile-and-preflight)). Those stacks have their own deploys, outside this ADR.
2. Approve `diff.txt` only if it shows nothing but the `DataKey` KeyPolicy condition change in `Openfatture-prod-Data`.
3. List the log groups that use the key. The commands print names only:

   ```sh
   KEY_ID=$(aws cloudformation describe-stack-resource --stack-name Openfatture-prod-Data --logical-resource-id DataKey17AFBB84 --query StackResourceDetail.PhysicalResourceId --output text)
   KEY_ARN=$(aws kms describe-key --key-id "$KEY_ID" --query KeyMetadata.Arn --output text)
   aws logs describe-log-groups --region eu-south-1 --query "logGroups[?kmsKeyId=='$KEY_ARN'].logGroupName" --output text
   ```

   Every name must start with `Openfatture-prod-` or `/aws/lambda/Openfatture-prod-`. The 2026-11-30 inventory lists two: `ApiLogs` and `AccessLogs`. Once the PR-04 App stack is deployed, `OpsLogs` and `WebDeploymentLogs` (`Openfatture-prod-App-…`) appear too. If any other name appears, stop and escalate to the owner. The deploy gate refuses that case too. Record the list (names only) in the PR or in the deploy evidence.

### Verification after the deploy

Wait at least 10 minutes after `UPDATE_COMPLETE`: a key-policy change can take several minutes to reach every KMS host. Then:

```sh
START=$(( $(date +%s) * 1000 ))
API_URL=$(aws cloudformation describe-stacks --stack-name Openfatture-prod-App --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)
curl -sS -o /dev/null -w '%{http_code}\n' "$API_URL/health"
for ID in ApiLogs3D05D88B AccessLogs8B620ECA; do
  GROUP=$(aws cloudformation describe-stack-resource --stack-name Openfatture-prod-App --logical-resource-id "$ID" --query StackResourceDetail.PhysicalResourceId --output text)
  echo "$ID"; aws logs filter-log-events --log-group-name "$GROUP" --start-time "$START" --max-items 5 --query 'events[].timestamp' --output text
done
```

The `filter-log-events` call prints timestamps only, never log content. Log ingestion and access-log delivery lag behind the request, so an empty result is not yet a failure:

- Repeat the `for` loop every 30 seconds for up to 5 minutes.
- If a group is still empty, wait about 10 minutes and run the whole block again, with a new `START`.
- Optionally, check that CloudTrail shows no denied KMS call from CloudWatch Logs since the deploy: `aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventSource,AttributeValue=kms.amazonaws.com --start-time <deploy time> --query "Events[?contains(CloudTrailEvent, 'logs.') && contains(CloudTrailEvent, 'AccessDenied')].[EventTime,EventName]" --output text`.

**Failure:** either group is still empty after the second round, or any of these commands returns an error (for example `AccessDeniedException` or a KMS error). Then run the rollback above and investigate.

**Success:** both groups print at least one timestamp. Record the result as a dated entry in `docs/deployment.md`, with the deploy time, the commit and the timestamp counts per group (no log content), and tick the PR-05 item on tracking issue #2.

## Sintesi (IT)

La chiave KMS `DataKey` dello stack Data cifra anche i gruppi di log `ApiLogs` e `AccessLogs` dello stack App (e, da PR-04, `OpsLogs` e `WebDeploymentLogs`). Finora la sua policy permetteva a CloudWatch Logs di usarla per **qualsiasi** gruppo di log dell'account e della Regione (`log-group:*`). Indicare gli ARN dei gruppi creerebbe un ciclo tra stack, e assegnare nomi fissi sostituirebbe gruppi di log conservati. Per questo la condizione si restringe **per nome**: `log-group:Openfatture-<stage>-*` e `log-group:/aws/lambda/Openfatture-<stage>-*`.

I nomi generati da CloudFormation iniziano sempre con il nome dello stack. Basta quindi lasciare i nomi generati oppure, per un nome esplicito, usare il prefisso `Openfatture-<stage>-` (o `/aws/lambda/Openfatture-<stage>-` per un gruppo Lambda). Gli stack Data e App rifiutano già al synth un nome senza questo prefisso. L'istruzione si trova ora accanto alla chiave in `infra/src/data-stack.ts`. Il test `infra/test/log-groups.test.ts` elenca ogni gruppo di log di ogni stack: le risorse di log, le proprietà che nominano un gruppo, ogni ARN di gruppo (per esempio la destinazione dei log di accesso) e i gruppi impliciti delle Lambda. Fallisce se un gruppo non rispetta lo schema, o se un'altra istruzione della policy raggiunge CloudWatch Logs.

**Prima dell'approvazione.** Il titolare esegue `npm run deploy:prod -- plan --stacks Data` e approva `diff.txt` solo se mostra soltanto la modifica alla condizione della `DataKey`. Un plan completo mostrerebbe anche le modifiche in sospeso di App e SdiTest, che hanno deploy propri. Con `aws logs describe-log-groups` (solo i nomi) verifica che ogni gruppo cifrato con la chiave inizi con `Openfatture-prod-` o `/aws/lambda/Openfatture-prod-`. Se compare un altro nome, si ferma e decide il titolare. Anche il deploy lo rifiuta, con il controllo `key-log-groups`.

**Dopo il deploy.** Si attendono almeno 10 minuti, perché la policy della chiave si propaga in qualche minuto. Poi si invia una richiesta a `/health` e si verifica con `aws logs filter-log-events` (solo i timestamp) che `ApiLogs` e `AccessLogs` ricevano ancora eventi. Si ripete ogni 30 secondi per 5 minuti e, se serve, si rifà tutto dopo circa 10 minuti. È un errore se un gruppo resta vuoto dopo il secondo giro, o se un comando restituisce un errore (per esempio `AccessDeniedException`). L'esito (solo orari e conteggi) va registrato in `docs/deployment.md` e sull'issue #2.

**Rollback.** I deploy partono solo da `origin/main`, quindi non si può rifare il deploy del commit precedente. Si apre una PR che annulla PR-05 (`git revert`), con CI verde e revisione: il piano non prevede eccezioni d'urgenza. Dopo il merge si esegue `npm run deploy:prod -- plan --stacks Data`, si controlla che il diff riporti solo la condizione a `log-group:*`, e il titolare esegue `npm run deploy:prod -- deploy --owner-approved <sha256>`. Fino ad allora i due gruppi non ricevono nuovi eventi e quelli salvati non sono leggibili, ma nulla viene cancellato.

Lo schema è una convenzione di nomi: il vero confine restano i permessi IAM su CloudWatch Logs.
