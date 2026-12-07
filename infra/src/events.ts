import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArnFormat, CfnOutput, Duration, Fn, RemovalPolicy, type Stack, aws_cloudwatch as cloudwatch, aws_iam as iam, aws_lambda as lambda, aws_lambda_event_sources as sources, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_scheduler as scheduler, aws_scheduler_targets as targets, aws_sns as sns, aws_sqs as sqs } from 'aws-cdk-lib';
import type { DataStack } from './data-stack.js';
import { METRIC_NAMESPACE, notify, RESERVED_CONCURRENCY } from './operations.js';
import { STREAM_ROUTER_FILTER } from '../../apps/api/src/repo/stream-filter.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The router's event-source mapping and the alarm thresholds of plan §4.4 (PR-21). */
export const STREAM_ROUTER = { batchSize: 100, maximumRetryAttempts: 10, maximumRecordAgeSeconds: 21_600, timeoutSeconds: 60, iteratorAgeAlarmMs: 5 * 60_000 } as const;
export const SCHEDULER = { timeoutSeconds: 60, rateMinutes: 1 } as const;
/**
 * Ledger actions. Both write items (marks, buffer lines, deliveries; the scheduler its cursors) only in the partitions
 * named here; the scheduler also reads, queries and (until PR-35 moves the sweep to GSI2) scans. Neither deletes.
 */
export const TABLE_WRITE_ACTIONS = ['dynamodb:PutItem', 'dynamodb:UpdateItem'] as const;
export const ROUTER_WRITE_PARTITIONS = ['CMP#*', 'AUDBUF#*'] as const;
export const SCHEDULER_WRITE_PARTITIONS = ['CMP#*', 'AUDBUF#*', 'AUDARCH', 'SWEEP'] as const;
export const SCHEDULER_READ_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:Scan'] as const;
/** Audit objects are locked 11 calendar years, never fewer than 4,017 days; the grant asks a little less for rounding. */
export const AUDIT_MIN_RETENTION_DAYS = 4_015;
/** The DataKey actions DynamoDB needs from a caller of the encrypted table, as the API has them. */
const DATA_KEY_ACTIONS = ['kms:Decrypt', 'kms:DescribeKey', 'kms:Encrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*'] as const;
/** The scheduler writes only below this prefix of FiscalArchive (plan §4.9). */
export const AUDIT_ARCHIVE_PREFIX = 'audit/';

export interface EventsCoreProps {
  stage: string;
  data: DataStack;
  topic: sns.ITopic;
  /** Unit tests supply inline code; deployments bundle apps/api/src/handlers. */
  code?: lambda.Code;
}

/**
 * The events core (plan §4.4, §4.9, ARCH-04, ADR-0028): the stream router on the Ledger stream, the queues it feeds,
 * the every-minute scheduler with its UNDISP sweep and audit archive, and their alarms. Every queue holds keys only
 * (no customer data), so SQS-managed encryption is enough; the Ledger, the Outbox and FiscalArchive use the DataKey.
 */
export function eventsCore(scope: Stack, props: EventsCoreProps) {
  const { stage, data, topic } = props;
  const queue = (id: string, extra: Partial<sqs.QueueProps> = {}) => new sqs.Queue(scope, id, { encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, retentionPeriod: Duration.days(14), removalPolicy: RemovalPolicy.RETAIN, ...extra });
  // Where the router's mapping sends the position (shard, sequence numbers) of a record it gave up on; never the record.
  const streamFailures = queue('StreamFailures');
  const deliveriesDlq = queue('WebhookDeliveriesDeadLetters');
  // The deliverer (PR-41) runs 10 s; 6x that is SQS's advice for a Lambda consumer. A message waits at most one
  // 15-minute delay, so a day of retention is plenty; later retries are `next_attempt_at` items (§4.4).
  const deliveries = queue('WebhookDeliveries', { visibilityTimeout: Duration.seconds(60), retentionPeriod: Duration.days(1), deadLetterQueue: { queue: deliveriesDlq, maxReceiveCount: 5 } });

  const fn = (id: string, entry: string, description: string, settings: { reserved: number; timeoutSeconds: number; memorySize: number; environment: Record<string, string>; async?: Pick<lambda.FunctionOptions, 'retryAttempts' | 'maxEventAge'> }) => {
    // Generated name (Openfatture-<stage>-App-…): the DataKey admits log groups by that prefix (ADR-0027).
    const logGroup = new logs.LogGroup(scope, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    const common = {
      description, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: settings.memorySize,
      timeout: Duration.seconds(settings.timeoutSeconds), logGroup, tracing: lambda.Tracing.ACTIVE, reservedConcurrentExecutions: settings.reserved, ...settings.async,
      environment: { NODE_ENV: 'production', TABLE_NAME: data.table.tableName, ...settings.environment },
    };
    const created = props.code
      ? new lambda.Function(scope, id, { ...common, handler: 'index.handler', code: props.code })
      : new nodejs.NodejsFunction(scope, id, {
          ...common, entry: path.join(root, entry), handler: 'handler', depsLockFilePath: path.join(root, 'package-lock.json'), projectRoot: root,
          bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: [], format: nodejs.OutputFormat.CJS },
        });
    data.encryptionKey.grant(created, ...DATA_KEY_ACTIONS);
    return { fn: created, logGroup };
  };
  // Item writes only in the partitions a role owns (DynamoDB authorizes each item of a transaction this way).
  const writes = (grantee: lambda.IFunction, partitions: readonly string[]) => grantee.addToRolePolicy(new iam.PolicyStatement({
    actions: [...TABLE_WRITE_ACTIONS], resources: [data.table.tableArn],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...partitions] }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));

  const { fn: router } = fn('StreamRouter', 'apps/api/src/handlers/stream-router.ts', 'OpenFatture stream router: dispatches outbox events and audit records, queues jobs and webhook deliveries (plan §4.4)', {
    reserved: RESERVED_CONCURRENCY.streamRouter, timeoutSeconds: STREAM_ROUTER.timeoutSeconds, memorySize: 256,
    environment: { OUTBOX_QUEUE_URL: data.outbox.queueUrl, WEBHOOK_DELIVERIES_QUEUE_URL: deliveries.queueUrl },
  });
  writes(router, ROUTER_WRITE_PARTITIONS);
  // The Outbox's ARN from the URL the Data stack already exports (…/<account>/<queue name>): its ARN has no export,
  // and adding one would take a Data deploy. Its messages use the DataKey, granted above.
  const outboxArn = scope.formatArn({ service: 'sqs', resource: Fn.select(4, Fn.split('/', data.outbox.queueUrl)), arnFormat: ArnFormat.NO_RESOURCE_NAME });
  router.addToRolePolicy(new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [outboxArn] }));
  deliveries.grantSendMessages(router);
  // Reads the stream (granted by the mapping) from its oldest record, so nothing written before the first deploy is
  // skipped. Lambda drops every record the filter refuses before the router runs.
  router.addEventSource(new sources.DynamoEventSource(data.table, {
    startingPosition: lambda.StartingPosition.TRIM_HORIZON, batchSize: STREAM_ROUTER.batchSize, parallelizationFactor: 1,
    bisectBatchOnError: true, retryAttempts: STREAM_ROUTER.maximumRetryAttempts, maxRecordAge: Duration.seconds(STREAM_ROUTER.maximumRecordAgeSeconds),
    onFailure: new sources.SqsDlq(streamFailures), filters: [lambda.FilterCriteria.filter(STREAM_ROUTER_FILTER)],
  }));

  const { fn: schedulerFunction, logGroup: schedulerLogs } = fn('Scheduler', 'apps/api/src/handlers/scheduler.ts', 'OpenFatture scheduler: the UNDISP reconciliation sweep and the daily audit archive (plan §4.4, §4.9)', {
    reserved: RESERVED_CONCURRENCY.scheduler, timeoutSeconds: SCHEDULER.timeoutSeconds, memorySize: 512,
    // PR-35 switches the sweep to GSI2 (`gsi2`, behind a deploy-profile flag once PR-26's index is ACTIVE), grants the
    // scheduler that index by name (DataStack.grantWorkQueueRead) and removes the Scan grant.
    environment: { FISCAL_ARCHIVE_BUCKET: data.fiscalArchive.bucketName, UNDISPATCHED_SOURCE: 'scan' },
    // Lambda retries a failed asynchronous invocation twice by default: none here, the next tick runs a minute later.
    async: { retryAttempts: 0, maxEventAge: Duration.seconds(SCHEDULER.timeoutSeconds) },
  });
  // On the table ARN alone, never through CDK's table grant: once the Ledger has an index that also covers
  // `<table>/index/*`, GSI2's cross-tenant work queues included (PR-18). The scheduler's GSI2 grant is PR-35's.
  iam.Grant.addToPrincipal({ grantee: schedulerFunction, actions: [...SCHEDULER_READ_ACTIONS], resourceArns: [data.table.tableArn] });
  writes(schedulerFunction, SCHEDULER_WRITE_PARTITIONS);
  // Write only, below audit/, and only locked in governance mode for (about) 11 years: no read, no delete, no other prefix.
  schedulerFunction.addToRolePolicy(new iam.PolicyStatement({
    actions: ['s3:PutObject', 's3:PutObjectRetention'], resources: [data.fiscalArchive.arnForObjects(`${AUDIT_ARCHIVE_PREFIX}*`)],
    conditions: { StringEquals: { 's3:object-lock-mode': 'GOVERNANCE' }, NumericGreaterThanEquals: { 's3:object-lock-remaining-retention-days': String(AUDIT_MIN_RETENTION_DAYS) } },
  }));
  // The sweep's dispatches are what the router missed (gave up on, or more than 2 minutes late): a metric for an alarm.
  // It matches the tick's JSON line in Lambda's Text log format (the default; the infra test keeps it).
  const sweepDispatched = new logs.MetricFilter(scope, 'SweepDispatchedFilter', {
    logGroup: schedulerLogs, metricNamespace: `${METRIC_NAMESPACE}/${stage}`, metricName: 'SweepDispatched', metricValue: '$.sweep.dispatched',
    filterPattern: logs.FilterPattern.all(logs.FilterPattern.stringValue('$.msg', '=', 'scheduler.tick'), logs.FilterPattern.numberValue('$.sweep.dispatched', '>', 0)),
  }).metric({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM });
  // No retries and a one-minute window: the next tick runs a minute later anyway.
  new scheduler.Schedule(scope, 'SchedulerTick', {
    description: 'OpenFatture scheduler, every minute (plan §4.4)', schedule: scheduler.ScheduleExpression.rate(Duration.minutes(SCHEDULER.rateMinutes)),
    target: new targets.LambdaInvoke(schedulerFunction, { input: scheduler.ScheduleTargetInput.fromObject({ scheduled: scheduler.ContextAttribute.scheduledTime }), retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
  });

  const alarm = (id: string, name: string, props: Omit<cloudwatch.AlarmProps, 'alarmName' | 'treatMissingData'> & { treatMissingData?: cloudwatch.TreatMissingData }) =>
    new cloudwatch.Alarm(scope, id, { alarmName: `openfatture-${stage}-${name}`, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, ...props });
  const depth = (target: sqs.Queue) => target.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: cloudwatch.Stats.MAXIMUM });
  notify(topic,
    alarm('StreamRouterIteratorAge', 'stream-router-iterator-age', {
      metric: router.metric('IteratorAge', { period: Duration.minutes(1), statistic: cloudwatch.Stats.MAXIMUM }), threshold: STREAM_ROUTER.iteratorAgeAlarmMs, evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      alarmDescription: 'IT: il router dello stream è indietro di oltre 5 minuti; leggi StreamRouterLogs (router.record_failed) e controlla la concorrenza riservata della funzione. EN: the stream router is more than 5 minutes behind; read StreamRouterLogs (router.record_failed) and check the function\'s reserved concurrency.',
    }),
    alarm('StreamFailuresDepth', 'stream-failures', {
      metric: depth(streamFailures), threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: il router ha rinunciato a un record dello stream; ispeziona il messaggio in StreamFailures (shard e numeri di sequenza) e leggi StreamRouterLogs: lo sweep dello scheduler smista comunque eventi e audit (infra/README.md). EN: the router gave up on a stream record; inspect the message in StreamFailures (shard and sequence numbers) and read StreamRouterLogs: the scheduler\'s sweep still dispatches events and audit records (infra/README.md).',
    }),
    alarm('WebhookDeliveriesDeadLettersDepth', 'webhook-deliveries-dead-letters', {
      metric: depth(deliveriesDlq), threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: messaggi nella dead-letter queue delle consegne webhook; ispeziona il messaggio dalla console SQS: il deliverer arriva con la PR-41. EN: messages in the webhook deliveries dead-letter queue; inspect the message in the SQS console: the deliverer arrives with PR-41.',
    }),
    alarm('SweepDispatched', 'sweep-dispatched', {
      metric: sweepDispatched, threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: lo sweep ha smistato eventi o record di audit che il router non aveva gestito entro 2 minuti: il router è fermo, in ritardo o ha rinunciato a dei record; controlla la mappatura dello stream (State), StreamFailures e StreamRouterLogs. EN: the sweep dispatched events or audit records the router had not handled within 2 minutes: the router is stopped, late or gave up on records; check the stream mapping (State), StreamFailures and StreamRouterLogs.',
    }),
    // A sweep runs every 5 minutes, the archive every minute: one failure in 2 of 3 windows is a failing scheduler.
    alarm('SchedulerErrors', 'scheduler-errors', {
      metric: schedulerFunction.metricErrors({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM }), threshold: 1, evaluationPeriods: 3, datapointsToAlarm: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: lo scheduler fallisce (sweep degli eventi non smistati o archivio dell\'audit); leggi SchedulerLogs (scheduler.tick, sweep.failed). EN: the scheduler fails (undispatched-event sweep or audit archive); read SchedulerLogs (scheduler.tick, sweep.failed).',
    }),
    // Missing data is the signal: no invocation for 15 minutes.
    alarm('SchedulerMissedRun', 'scheduler-missed-run', {
      metric: schedulerFunction.metricInvocations({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM }), threshold: 1, evaluationPeriods: 3, datapointsToAlarm: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD, treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      alarmDescription: 'IT: lo scheduler non gira da 15 minuti, quindi sweep e archivio dell\'audit sono fermi; controlla che la schedule SchedulerTick di EventBridge Scheduler sia abilitata e che la funzione abbia la sua concorrenza riservata. EN: the scheduler has not run for 15 minutes, so the sweep and the audit archive are stalled; check that the SchedulerTick EventBridge Scheduler schedule is enabled and that the function still has its reserved concurrency.',
    }),
  );
  new CfnOutput(scope, 'StreamRouterFunctionName', { value: router.functionName });
  new CfnOutput(scope, 'SchedulerFunctionName', { value: schedulerFunction.functionName });
  new CfnOutput(scope, 'StreamFailuresQueueUrl', { value: streamFailures.queueUrl });
  new CfnOutput(scope, 'WebhookDeliveriesQueueUrl', { value: deliveries.queueUrl });
  return { router, scheduler: schedulerFunction, streamFailures, deliveries, deliveriesDlq };
}
