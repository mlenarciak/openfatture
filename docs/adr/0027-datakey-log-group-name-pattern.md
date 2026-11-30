# ADR-0027: Narrow the DataKey log-group condition by name pattern

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision:** none of D-01…D-26; it records how [roadmap §4.6](../roadmap.md#46-secrets-and-keys) narrows the key policy
- **Review findings:** ARCH-08
- **Roadmap items:** PR-05

## Context

The `DataKey` KMS key lives in `Openfatture-<stage>-Data`. It encrypts the Ledger table, the Artifacts bucket, the outbox queues and two log groups of the App stack: `ApiLogs` (the API Lambda) and `AccessLogs` (the HTTP API stage). For CloudWatch Logs to use the key, the key policy has a statement for the `logs.<region>.amazonaws.com` service principal. Its condition on `kms:EncryptionContext:aws:logs:arn` says which log groups may use the key.

The deployed condition is `ArnLike` on `log-group:*`, so any log group in the account and Region may use the key. Three ways to narrow it were considered:

- **The two log-group ARNs.** The key policy would reference App resources from the Data stack. The App stack already imports from Data, so this is a cross-stack cycle.
- **Fixed log-group names.** A new `LogGroupName` replaces a log group. `ApiLogs` and `AccessLogs` are retained, so the old groups would be orphaned and the history split.
- **A name pattern.** CloudFormation generates physical names as `<stack name>-<logical ID>-<random suffix>`, and every stack is named `Openfatture-<stage>-<Role>`. So every generated log-group name, and every implicit Lambda group `/aws/lambda/<generated function name>`, starts with `Openfatture-<stage>-`. The pattern needs no reference and no rename, and it covers the Lambdas that later PRs add (router, deliverer, worker, ingest, scheduler, triggers).

## Decision

1. The CloudWatch Logs statement of the `DataKey` policy keeps its principal and actions. Its condition becomes `ArnLike` on two log-group ARNs in the stack's account and Region, with these name parts:
   - `log-group:Openfatture-<stage>-*`
   - `log-group:/aws/lambda/Openfatture-<stage>-*`
2. The statement is defined next to the key, in `infra/src/data-stack.ts`. The patterns come from one function, `dataKeyLogGroupNamePatterns` in `infra/src/log-groups.ts`. Before this change, App stack code added the statement to the Data key. The synthesized Data template keeps the statement in the same place, and the App and SdiTest templates do not change.
3. Log groups and Lambda functions keep the names that CloudFormation generates. A resource that needs an explicit name gives it the `Openfatture-<stage>-` prefix (or `/aws/lambda/Openfatture-<stage>-` for a Lambda group).
4. `infra/test/log-groups.test.ts` synthesizes the `prod` profile and the `dev` stage. It lists every log group of every stack: each `AWS::Logs::LogGroup`, each log-group property of another resource (Lambda `LoggingConfig`, ECS `awslogs-group`, log-retention and flow-log names) and the implicit group of each Lambda function. It checks each one against the synthesized key policy with IAM `ArnLike` semantics. It also checks that every stack has one of the known names, and that a log group or function named outside the pattern fails the check.

## Consequences

- The CloudFormation diff is one in-place update of the `DataKey` key policy: the condition values change. Nothing is replaced, no export changes, and the App and SdiTest stacks have no diff. The deploy preflight classifies it as a Data change that the owner approves from the saved diff.
- `ApiLogs` and `AccessLogs` keep their names and their key, and they still match the pattern. The receiver log group of the SdI TEST stack also matches the pattern, but it is not encrypted with the `DataKey`; the SdiTest stack keeps its own `InboxKey` for its inbox.
- The pattern is a naming convention, not proof of ownership. Anyone allowed to create a log group named `Openfatture-<stage>-…` in the account, and to associate the key with it, can still use the key for that log group. IAM permissions on CloudWatch Logs stay the real boundary (see ADR-0001 on the account placement).
- CloudFormation shortens long generated names by cutting the logical ID and keeping the stack name (production shows `Openfatture-prod-SdiTest-CustomVpcRestrictDefaultS…`). The stack names are short, and the test models this shortening.
- **Rollback:** redeploy the previous commit, which restores the `log-group:*` condition. No data changes in either direction.

### Verification after the deploy

The owner runs `npm run deploy:prod -- plan` and approves the saved `diff.txt` only if it shows the `DataKey` key policy as the only change. After the deploy:

1. Send one request that writes to both log groups:
   `curl -sS -o /dev/null -w '%{http_code}\n' "$(aws cloudformation describe-stacks --stack-name Openfatture-prod-App --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)/health"`
2. Find the names of the two groups:
   `aws cloudformation describe-stack-resource --stack-name Openfatture-prod-App --logical-resource-id ApiLogs3D05D88B --query StackResourceDetail.PhysicalResourceId --output text`, and the same with `AccessLogs8B620ECA`.
3. For each group, check that events arrived after the request, printing timestamps only and no log content:
   `aws logs filter-log-events --log-group-name <name> --start-time <epoch ms just before step 1> --max-items 5 --query 'events[].timestamp'`

An empty list for either group means the key refused the group. Roll back, then investigate.

## Sintesi (IT)

La chiave KMS `DataKey` dello stack Data cifra anche i gruppi di log `ApiLogs` e `AccessLogs` dello stack App. Finora la sua policy permetteva a CloudWatch Logs di usarla per **qualsiasi** gruppo di log dell'account (`log-group:*`). Indicare i due ARN creerebbe un ciclo tra stack, e assegnare nomi fissi sostituirebbe gruppi di log conservati. Per questo la condizione si restringe **per nome**: `log-group:Openfatture-<stage>-*` e `log-group:/aws/lambda/Openfatture-<stage>-*`. I nomi generati da CloudFormation iniziano sempre con il nome dello stack, quindi servono solo i nomi generati, oppure il prefisso `Openfatture-<stage>-` per un nome esplicito. L'istruzione si trova ora accanto alla chiave in `infra/src/data-stack.ts`. Il test `infra/test/log-groups.test.ts` elenca ogni gruppo di log di ogni stack, compresi quelli impliciti delle Lambda, e fallisce se uno non rispetta lo schema. Il diff CloudFormation riguarda solo la policy della chiave, con un aggiornamento senza sostituzione, e il titolare lo approva dal diff salvato. Dopo il deploy si invia una richiesta a `/health` e si verifica con `aws logs filter-log-events` (solo i timestamp) che `ApiLogs` e `AccessLogs` ricevano ancora eventi. Il rollback è il deploy del commit precedente. Lo schema è una convenzione di nomi: il vero confine restano i permessi IAM su CloudWatch Logs.
