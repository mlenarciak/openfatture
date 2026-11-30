import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Duration, RemovalPolicy, type Stack, aws_cloudwatch as cloudwatch, aws_cloudwatch_actions as actions, aws_events as events, aws_events_targets as eventTargets, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_sns as sns } from 'aws-cdk-lib';
import type { DataStack } from './data-stack.js';
import type { ExpiryChecks } from './ops-context.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Reserved concurrency per OpenFatture function (plan §4.9, SEC-05); the sum stays ≤ 150 of the account's 400. */
export const RESERVED_CONCURRENCY = { api: 60, ops: 2 } as const;
export const RESERVED_CONCURRENCY_CEILING = 150;
/** Monthly cost budget for resources tagged Application=openfatture (plan §4.9, §4.10: ≈ $50 today plus ≈ $20–24 planned). */
export const DEFAULT_MONTHLY_BUDGET_USD = 100;
export const METRIC_NAMESPACE = 'OpenFatture';

/** The one alarms topic of a stage (plan §4.9): a fixed name, and an e-mail subscription only when the address is supplied. */
export function alarmsTopic(scope: Stack, stage: string, email?: string): sns.Topic {
  const topic = new sns.Topic(scope, 'Alarms', { topicName: `openfatture-${stage}-alarms`, displayName: `OpenFatture ${stage} alarms` });
  // A fixed construct ID: EmailSubscription would derive the logical ID from the address and leak it into saved diffs.
  if (email) new sns.Subscription(scope, 'AlarmsEmail', { topic, protocol: sns.SubscriptionProtocol.EMAIL, endpoint: email });
  return topic;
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
  checks: ExpiryChecks;
  budgetUsd: number;
  /** Unit tests supply inline code; deployments bundle apps/api/src/ops/lambda.ts. */
  code?: lambda.Code;
}

/**
 * The daily ops Lambda (06:00 UTC): certificate and pin expiry notices to the topic, and the cost metrics behind the
 * CostMonthToDate (80% of the budget) and CostForecast (100%) alarms. Its role reads only what it checks.
 */
export function opsMonitor(scope: Stack, props: OpsMonitorProps): lambda.Function {
  const { stage, data, topic, checks, budgetUsd } = props;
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
      COST_TAG_KEY: 'Application', COST_TAG_VALUE: 'openfatture', COST_BUDGET_USD: String(budgetUsd), METRIC_NAMESPACE,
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
  if (checks.certificates.length) fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['acm:DescribeCertificate'], resources: checks.certificates.map(certificate => certificate.arn) }));
  // Cost Explorer has no resource-level permissions.
  fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ce:GetCostAndUsage', 'ce:GetCostForecast'], resources: ['*'] }));
  new events.Rule(scope, 'OpsDaily', {
    description: 'Daily OpenFatture ops checks', schedule: events.Schedule.cron({ minute: '0', hour: '6' }),
    targets: [new eventTargets.LambdaFunction(fn, { retryAttempts: 2, maxEventAge: Duration.hours(6) })],
  });
  const cost = (metricName: string) => new cloudwatch.Metric({ namespace: METRIC_NAMESPACE, metricName, dimensionsMap: { Stage: stage }, statistic: cloudwatch.Stats.MAXIMUM, period: Duration.days(1) });
  const daily = { evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD };
  notify(topic,
    new cloudwatch.Alarm(scope, 'OpsErrors', { ...daily, metric: fn.metricErrors({ period: Duration.days(1) }), threshold: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: i controlli ops giornalieri sono falliti, leggi OpsLogs. EN: the daily ops checks failed, read OpsLogs.' }),
    // Cost metrics arrive once a day; a missing day keeps the state instead of resetting it.
    new cloudwatch.Alarm(scope, 'CostMonthToDate', { ...daily, metric: cost('CostMonthToDateUsd'), threshold: budgetUsd * 0.8, treatMissingData: cloudwatch.TreatMissingData.IGNORE, alarmDescription: `IT: costo del mese all'80% del budget di ${budgetUsd} USD. EN: Application=openfatture month-to-date cost reached 80% of the ${budgetUsd} USD monthly budget.` }),
    new cloudwatch.Alarm(scope, 'CostForecast', { ...daily, metric: cost('CostForecastUsd'), threshold: budgetUsd, treatMissingData: cloudwatch.TreatMissingData.IGNORE, alarmDescription: `IT: la previsione del mese supera il budget di ${budgetUsd} USD. EN: Application=openfatture forecast cost exceeds the ${budgetUsd} USD monthly budget.` }),
  );
  return fn;
}
