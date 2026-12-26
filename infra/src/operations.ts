import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Annotations, Aws, CfnOutput, Duration, RemovalPolicy, type Stack, aws_cloudwatch as cloudwatch, aws_cloudwatch_actions as actions, aws_events as events, aws_events_targets as eventTargets, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_sns as sns, aws_sqs as sqs } from 'aws-cdk-lib';
import type { DataStack } from './data-stack.js';
import type { ExpiryChecks } from './ops-context.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Reserved concurrency per OpenFatture function (plan §4.9, SEC-05); the sum stays ≤ 150 of the account's 400. The two
 * Cognito triggers of UsersV2 share the plan's "triggers 5".
 */
export const RESERVED_CONCURRENCY = { api: 60, fatturapaWorker: 20, ops: 2, preSignUp: 3, customMessage: 2, streamRouter: 5, scheduler: 2, recurringDrafts: 1, providerWorker: 5, webhookDelivery: 10, webhookAlerts: 1, sdiSender: 3, sdiReceipts: 4, sdiSignature: 4 } as const;
export const RESERVED_CONCURRENCY_CEILING = 150;
/** Monthly cost budget for resources tagged Application=openfatture (plan §4.9, §4.10: ≈ $50 today plus ≈ $20–24 planned). */
export const DEFAULT_MONTHLY_BUDGET_USD = 100;
export const METRIC_NAMESPACE = 'OpenFatture';

/** The one alarms topic of a stage (plan §4.9): a fixed name, and an e-mail subscription only when the address is supplied. */
export function alarmsTopic(scope: Stack, stage: string, email?: string): sns.Topic {
  const topic = new sns.Topic(scope, 'Alarms', { topicName: `openfatture-${stage}-alarms`, displayName: `OpenFatture ${stage} alarms` });
  // A fixed construct ID: EmailSubscription would derive the logical ID from the address and leak it into saved diffs.
  if (email) new sns.Subscription(scope, 'AlarmsEmail', { topic, protocol: sns.SubscriptionProtocol.EMAIL, endpoint: email });
  // An info, not a warning: `cdk synth --strict` (CI) synthesizes dev without an address and must keep passing.
  else Annotations.of(topic).addInfo('No alarmEmail: alarms and expiry notices have no email recipient. Pass -c alarmEmail=you@example.com (infra/README.md).');
  return topic;
}

/** Operators can read the original notification even if nobody confirmed the email subscription. */
function alarmInbox(scope: Stack, topic: sns.ITopic) {
  const receiver = (id: string) => {
    const queue = new sqs.Queue(scope, id, {
      encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, removalPolicy: RemovalPolicy.RETAIN,
      retentionPeriod: Duration.days(14), receiveMessageWaitTime: Duration.seconds(20),
    });
    const send = { actions: ['sqs:SendMessage'], resources: [queue.queueArn] };
    const policy = queue.addToResourcePolicy(new iam.PolicyStatement({
      ...send, principals: [new iam.ServicePrincipal('sns.amazonaws.com')],
      conditions: { ArnEquals: { 'aws:SourceArn': topic.topicArn }, StringEquals: { 'aws:SourceAccount': Aws.ACCOUNT_ID } },
    }));
    // Same-account identities with a broad SQS grant cannot inject messages directly.
    queue.addToResourcePolicy(new iam.PolicyStatement({
      ...send, effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      conditions: { ArnNotEquals: { 'aws:SourceArn': topic.topicArn } },
    }));
    new CfnOutput(scope, id + 'QueueUrl', { value: queue.queueUrl });
    return { queue, policy: policy.policyDependable! };
  };
  const inbox = receiver('AlarmInbox');
  const failures = receiver('AlarmDeliveryFailures');
  // Keep the SNS envelope (including MessageId). Only failed SNS deliveries go to the secondary queue.
  const subscription = new sns.CfnSubscription(scope, 'AlarmInboxSubscription', {
    topicArn: topic.topicArn, protocol: 'sqs', endpoint: inbox.queue.queueArn, rawMessageDelivery: false,
    redrivePolicy: { deadLetterTargetArn: failures.queue.queueArn },
  });
  subscription.node.addDependency(inbox.policy, failures.policy);
  notify(topic, new cloudwatch.Alarm(scope, 'AlarmDeliveryFailed', {
    alarmName: 'openfatture-prod-alarm-delivery-failed',
    metric: failures.queue.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1), statistic: 'Maximum' }),
    threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    alarmDescription: 'IT: SNS non ha consegnato un avviso, controlla AlarmDeliveryFailures e la policy di AlarmInbox. EN: SNS could not deliver an alert, check AlarmDeliveryFailures and the AlarmInbox policy.',
  }));
  return inbox.queue;
}

/** Every alarm notifies the topic when it fires and when it recovers. */
export function notify(topic: sns.ITopic, ...alarms: cloudwatch.Alarm[]) {
  const action = new actions.SnsAction(topic);
  for (const alarm of alarms) { alarm.addAlarmAction(action); alarm.addOkAction(action); }
}

export interface OpsMonitorProps {
  stage: string;
  data: DataStack;
  topic: sns.ITopic;
  /** Require a confirmed email subscription independently of the queue. */
  subscriptionExpected: boolean;
  checks: ExpiryChecks;
  budgetUsd: number;
  /** Unit tests supply inline code; deployments bundle apps/api/src/ops/lambda.ts. */
  code?: lambda.Code;
}

/** The ops Lambda runs once a day; a gap longer than this means the schedule, not a check, failed. */
export const MISSED_RUN_HOURS = 25;

/**
 * The daily ops Lambda (06:00 UTC): certificate and pin expiry notices to the topic, the alarms subscription check,
 * and the cost metrics behind the CostMonthToDate (80% of the budget) and CostForecast (100%) alarms. Its role reads
 * only what it checks. OpsErrors fires when a run fails, OpsMissedRun when no run happened.
 */
export function opsMonitor(scope: Stack, props: OpsMonitorProps): lambda.Function {
  const { stage, data, topic, checks, budgetUsd } = props;
  const inbox = stage === 'prod' ? alarmInbox(scope, topic) : undefined;
  const logGroup = new logs.LogGroup(scope, 'OpsLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
  const common = {
    description: 'OpenFatture daily ops checks: certificate and SdI pin expiry, monthly cost budget',
    runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64,
    memorySize: 256, timeout: Duration.seconds(60), logGroup,
    reservedConcurrentExecutions: RESERVED_CONCURRENCY.ops,
    // A failed run must not publish its notices again: the OpsErrors alarm reports the failure instead.
    retryAttempts: 0,
    environment: {
      STAGE: stage, ALARM_TOPIC_ARN: topic.topicArn, EXPIRY_CHECKS: JSON.stringify(checks),
      ALARM_SUBSCRIPTION_EXPECTED: String(props.subscriptionExpected),
      ...(inbox ? { ALARM_INBOX_ARN: inbox.queueArn } : {}),
      // The tags every OpenFatture resource carries (build-app.ts) and this account: see apps/api/src/ops/cost.ts.
      COST_TAG_KEY: 'Application', COST_TAG_VALUE: 'openfatture', COST_STAGE_TAG_KEY: 'Environment', COST_ACCOUNT_ID: scope.account,
      COST_BUDGET_USD: String(budgetUsd), METRIC_NAMESPACE,
    },
  };
  const fn = props.code
    ? new lambda.Function(scope, 'Ops', { ...common, handler: 'index.handler', code: props.code })
    : new nodejs.NodejsFunction(scope, 'Ops', {
        ...common, entry: path.join(root, 'apps/api/src/ops/lambda.ts'), handler: 'handler',
        depsLockFilePath: path.join(root, 'package-lock.json'), projectRoot: root,
        bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: [], format: nodejs.OutputFormat.CJS },
      });
  topic.grantPublish(fn);
  // Counts the subscriptions so a deleted or unconfirmed one fails the run; the endpoints are never logged.
  fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['sns:ListSubscriptionsByTopic'], resources: [topic.topicArn] }));
  if (checks.certificates.length) fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['acm:DescribeCertificate'], resources: checks.certificates.map(certificate => certificate.arn) }));
  // Cost Explorer has no resource-level permissions.
  fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ce:GetCostAndUsage', 'ce:GetCostForecast', 'ce:ListCostAllocationTags'], resources: ['*'] }));
  new events.Rule(scope, 'OpsDaily', {
    description: 'Daily OpenFatture ops checks', schedule: events.Schedule.cron({ minute: '0', hour: '6' }),
    targets: [new eventTargets.LambdaFunction(fn, { retryAttempts: 2, maxEventAge: Duration.hours(6) })],
  });
  const cost = (metricName: string) => new cloudwatch.Metric({ namespace: METRIC_NAMESPACE, metricName, dimensionsMap: { Stage: stage }, statistic: cloudwatch.Stats.MAXIMUM, period: Duration.days(1) });
  const daily = { evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD };
  const explorer = { it: `apri Cost Explorer filtrato su Application=openfatture e Environment=${stage}`, en: `open Cost Explorer filtered on Application=openfatture and Environment=${stage}` };
  notify(topic,
    new cloudwatch.Alarm(scope, 'OpsErrors', { ...daily, alarmName: `openfatture-${stage}-ops-errors`, metric: fn.metricErrors({ period: Duration.days(1) }), threshold: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: i controlli ops giornalieri sono falliti; leggi il log group OpsLogs, il rapporto elenca il controllo fallito. EN: the daily ops checks failed; read the OpsLogs log group, the report lists the failed check.' }),
    // Missing data is the signal here. 25 hourly periods: the previous 06:00 run stays in the window until today's
    // datapoint arrives, so a normal day never fires, and a skipped day fires about an hour after the missed run.
    new cloudwatch.Alarm(scope, 'OpsMissedRun', {
      alarmName: `openfatture-${stage}-ops-missed-run`, metric: fn.metricInvocations({ period: Duration.hours(1), statistic: cloudwatch.Stats.SUM }),
      threshold: 1, comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD, evaluationPeriods: MISSED_RUN_HOURS, datapointsToAlarm: MISSED_RUN_HOURS,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      alarmDescription: `IT: la Lambda ops non gira da ${MISSED_RUN_HOURS} ore, quindi avvisi di scadenza e controllo del budget sono fermi; controlla che la regola EventBridge OpsDaily sia abilitata e che la funzione abbia la sua concorrenza riservata. EN: the ops Lambda has not run for ${MISSED_RUN_HOURS} hours, so expiry notices and the budget check are stalled; check that the OpsDaily EventBridge rule is enabled and that the function still has its reserved concurrency.`,
    }),
    // Cost metrics arrive once a day; a missing day keeps the state instead of resetting it (OpsMissedRun covers the gap).
    new cloudwatch.Alarm(scope, 'CostMonthToDate', { ...daily, alarmName: `openfatture-${stage}-cost-month-to-date`, metric: cost('CostMonthToDateUsd'), threshold: budgetUsd * 0.8, treatMissingData: cloudwatch.TreatMissingData.IGNORE, alarmDescription: `IT: il costo del mese ha raggiunto l'80% del budget mensile di ${budgetUsd} USD; ${explorer.it}. EN: month-to-date cost reached 80% of the ${budgetUsd} USD monthly budget; ${explorer.en}.` }),
    new cloudwatch.Alarm(scope, 'CostForecast', { ...daily, alarmName: `openfatture-${stage}-cost-forecast`, metric: cost('CostForecastUsd'), threshold: budgetUsd, treatMissingData: cloudwatch.TreatMissingData.IGNORE, alarmDescription: `IT: la previsione del mese raggiunge il budget mensile di ${budgetUsd} USD; ${explorer.it}. EN: the month's forecast cost reaches the ${budgetUsd} USD monthly budget; ${explorer.en}.` }),
  );
  return fn;
}
