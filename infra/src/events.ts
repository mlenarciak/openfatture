import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArnFormat, AssetHashType, CfnOutput, DockerImage, Duration, Fn, RemovalPolicy, type Stack, aws_cloudwatch as cloudwatch, aws_iam as iam, aws_kms as kms, aws_lambda as lambda, aws_lambda_event_sources as sources, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_scheduler as scheduler, aws_scheduler_targets as targets, aws_sns as sns, aws_sqs as sqs } from 'aws-cdk-lib';
import { scheduleDrafts } from './recurring-drafts.js';
import { scheduleAlerts, type NotificationChannel } from './webhook-alerts.js';
import type { DataStack } from './data-stack.js';
import { METRIC_NAMESPACE, notify, RESERVED_CONCURRENCY } from './operations.js';
import { STREAM_ROUTER_FILTER } from '../../apps/api/src/repo/stream-filter.js';
import { bundleProviderWorker, PROVIDER_WORKER_ENTRY, PROVIDER_WORKER_HANDLER } from '../../apps/api/src/handlers/provider-worker-bundle.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The router's event-source mapping and the alarm thresholds of plan §4.4 (PR-21). */
export const STREAM_ROUTER = { batchSize: 100, maximumRetryAttempts: 10, maximumRecordAgeSeconds: 21_600, timeoutSeconds: 60, iteratorAgeAlarmMs: 5 * 60_000 } as const;
export const SCHEDULER = { timeoutSeconds: 60, rateMinutes: 1 } as const;
/**
 * The provider worker on the Outbox (PR-35, plan §4.4): 60 seconds (the Outbox's 180-second visibility is three
 * times that), batches of 10 with partial-batch failures, and at most as many concurrent runs as it reserves.
 */
export const PROVIDER_WORKER = { timeoutSeconds: 60, memorySize: 1024, batchSize: 10, maxBatchingWindowSeconds: 0 } as const;
/** The worker's Ledger actions, in the company partitions only: item reads, the AP11 query, and transaction writes. */
export const PROVIDER_WORKER_TABLE_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'] as const;
/**
 * It gets and checks items of the company partitions (`CMP#<company>`: the test profile, the company item), and reads
 * and writes test-mode partitions only (`CMP#<company>#test`); nothing live.
 */
export const PROVIDER_WORKER_COMPANY_ACTIONS = ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'] as const;
export const PROVIDER_WORKER_TEST_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:ConditionCheckItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'] as const;
export const PROVIDER_WORKER_COMPANY_PARTITIONS = [`CMP#cmp_${'?'.repeat(26)}`] as const;
export const PROVIDER_WORKER_WRITE_PARTITIONS = ['CMP#*#test'] as const;
/** Workspace, test mode only (live adapters come with PR-43, PR-44): it reads the canonical renders and writes the rest. */
export const PROVIDER_WORKER_READ_PREFIXES = ['test/renders/', 'test/prepared/', 'test/receipts/'] as const;
export const PROVIDER_WORKER_WRITE_PREFIXES = ['test/prepared/', 'test/receipts/'] as const;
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
  api: lambda.Function;
  recurringDrafts?: boolean;
  alerts?: NotificationChannel;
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

  const fn = (id: string, entry: string, description: string, settings: { ledgerOnly?: boolean; reserved: number; timeoutSeconds: number; memorySize: number; environment: Record<string, string>; async?: Pick<lambda.FunctionOptions, 'retryAttempts' | 'maxEventAge'>; bundled?: { code: lambda.Code; handler: string } }) => {
    // Generated name (Openfatture-<stage>-App-…): the DataKey admits log groups by that prefix (ADR-0027).
    const logGroup = new logs.LogGroup(scope, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    const common = {
      description, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: settings.memorySize,
      timeout: Duration.seconds(settings.timeoutSeconds), logGroup, tracing: lambda.Tracing.ACTIVE, reservedConcurrentExecutions: settings.reserved, ...settings.async,
      environment: { NODE_ENV: 'production', TABLE_NAME: data.table.tableName, ...settings.environment },
    };
    const created = props.code
      ? new lambda.Function(scope, id, { ...common, handler: 'index.handler', code: props.code })
      : settings.bundled ? new lambda.Function(scope, id, { ...common, ...settings.bundled })
      : new nodejs.NodejsFunction(scope, id, {
          ...common, entry: path.join(root, entry), handler: 'handler', depsLockFilePath: path.join(root, 'package-lock.json'), projectRoot: root,
          bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: [], format: nodejs.OutputFormat.CJS },
        });
    if (settings.ledgerOnly) {
      created.addToRolePolicy(new iam.PolicyStatement({
        actions: ['kms:Decrypt'], resources: [data.encryptionKey.keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `dynamodb.${scope.region}.amazonaws.com` } },
      }));
    } else data.encryptionKey.grant(created, ...DATA_KEY_ACTIONS);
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
  // Only mode partitions. No API credentials, memberships, secondary indexes or accounting archive.
  const modeKeys = ['CMP#*#live', 'CMP#*#test'];
  const ledger = (grantee: lambda.IFunction, actions: string[], partitions: string[]) => grantee.addToRolePolicy(new iam.PolicyStatement({
    actions, resources: [data.table.tableArn],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));
  ledger(router, ['dynamodb:Query'], modeKeys);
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
    environment: { FISCAL_ARCHIVE_BUCKET: data.fiscalArchive.bucketName, UNDISPATCHED_SOURCE: 'scan', WEBHOOK_DELIVERIES_QUEUE_URL: deliveries.queueUrl },
    // Lambda retries a failed asynchronous invocation twice by default: none here, the next tick runs a minute later.
    async: { retryAttempts: 0, maxEventAge: Duration.seconds(SCHEDULER.timeoutSeconds) },
  });
  // Ledger reads and the exact secondary index used for due deliveries are granted independently.
  schedulerFunction.addToRolePolicy(new iam.PolicyStatement({
    actions: ['dynamodb:Query'], resources: [data.table.tableArn + '/index/gsi2'],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['DUE#?'] }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));
  schedulerFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [deliveries.queueArn] }));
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

  if (props.recurringDrafts) {
    const drafts = fn('RecurringDrafts', 'apps/api/src/handlers/recurring-drafts.ts', 'OpenFatture prepares owner-authorised, unnumbered recurring invoice drafts', {
      ledgerOnly: true, reserved: RESERVED_CONCURRENCY.recurringDrafts, timeoutSeconds: 90, memorySize: 1024,
      environment: { RECURRING_DRAFTS_ENABLED: 'true' }, async: { retryAttempts: 0, maxEventAge: Duration.minutes(5) },
    });
    props.api.addEnvironment('RECURRING_DRAFTS_ENABLED', 'true');
    scheduleDrafts(scope, { ...drafts, stage, topic, tableArn: data.table.tableArn });
  }

  if (props.alerts) {
    const { pool, domain, configurationSet } = props.alerts;
    const worker = fn('WebhookAlerts', 'apps/api/src/handlers/webhook-alerts.ts', 'OpenFatture personal webhook disable alerts', {
      ledgerOnly: true, reserved: RESERVED_CONCURRENCY.webhookAlerts, timeoutSeconds: 90, memorySize: 512,
      environment: { WEBHOOK_ALERTS_ENABLED: 'true', COGNITO_V2_USER_POOL_ID: pool.userPoolId,
        TEAM_MAIL_FROM: 'no-reply@' + domain, TEAM_MAIL_CONFIGURATION_SET: configurationSet },
      async: { retryAttempts: 0, maxEventAge: Duration.minutes(5) },
    });
    props.api.addEnvironment('WEBHOOK_ALERTS_ENABLED', 'true');
    scheduleAlerts(scope, { ...worker, stage, topic, tableArn: data.table.tableArn, channel: props.alerts });
  }

  // Keep the signing key separate from the table's CMK. The API can wrap a new value but cannot recover one.
  const signingKey = new kms.Key(scope, 'WebhookSigningKey', {
    enableKeyRotation: true, removalPolicy: RemovalPolicy.RETAIN,
    description: 'OpenFatture webhook signing secrets, bound to company, mode, endpoint and key version',
  });
  const signing = (grantee: lambda.IFunction, action: string) => grantee.addToRolePolicy(new iam.PolicyStatement({
    actions: [action], resources: [signingKey.keyArn],
    conditions: { StringEquals: { 'kms:EncryptionContext:Purpose': 'openfatture-webhook' } },
  }));
  props.api.addEnvironment('WEBHOOK_SIGNING_KEY_ARN', signingKey.keyArn);
  signing(props.api, 'kms:Encrypt');
  const { fn: webhook } = fn('WebhookDelivery', 'apps/api/src/handlers/webhook-delivery.ts', 'OpenFatture signed HTTPS event delivery', {
    // The deliveries queue uses SQS-managed encryption. Only DynamoDB needs the table key on behalf of this worker.
    ledgerOnly: true, reserved: RESERVED_CONCURRENCY.webhookDelivery, timeoutSeconds: 10, memorySize: 512,
    environment: { WEBHOOK_SIGNING_KEY_ARN: signingKey.keyArn, WEBHOOK_DELIVERIES_QUEUE_URL: deliveries.queueUrl },
  });
  signing(webhook, 'kms:Decrypt');
  ledger(webhook, ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'], ['CMP#*', 'ACC#*']);
  ledger(webhook, ['dynamodb:PutItem', 'dynamodb:UpdateItem'], modeKeys);
  deliveries.grantSendMessages(webhook);
  webhook.addEventSource(new sources.SqsEventSource(deliveries, {
    batchSize: 1, reportBatchItemFailures: true, maxConcurrency: RESERVED_CONCURRENCY.webhookDelivery,
  }));

  // The provider worker (PR-35): the Outbox's consumer. Each message names a JOB# item, whose state lives in the Ledger.
  const providerCode = props.code ?? lambda.Code.fromAsset(path.dirname(PROVIDER_WORKER_ENTRY), {
    assetHashType: AssetHashType.OUTPUT, bundling: { image: DockerImage.fromRegistry('local-bundling-only'),
      local: { tryBundle: outputDir => { bundleProviderWorker(outputDir); return true; } } },
  });
  const { fn: providerWorker, logGroup: providerWorkerLogs } = fn('ProviderWorker', 'apps/api/src/handlers/provider-worker.ts', 'OpenFatture provider worker: runs transmission jobs from the Outbox with the sandbox adapter (plan §4.4, PR-35)', {
    reserved: RESERVED_CONCURRENCY.providerWorker, timeoutSeconds: PROVIDER_WORKER.timeoutSeconds, memorySize: PROVIDER_WORKER.memorySize,
    environment: { WORKSPACE_BUCKET: data.workspace.bucketName, OUTBOX_QUEUE_URL: data.outbox.queueUrl },
    // ES modules with the XSDs embedded (libxml2-wasm's top-level await), built locally and hashed by its output.
    bundled: {
      handler: PROVIDER_WORKER_HANDLER,
      code: providerCode,
    },
  });
  // Item operations on the table ARN alone (no index, no Scan, no delete): reads and checks in the company partitions,
  // writes in test-mode partitions only. Live jobs delegate the key to the isolated sender.
  const items = (actions: readonly string[], partitions: readonly string[]) => providerWorker.addToRolePolicy(new iam.PolicyStatement({
    actions: [...actions], resources: [data.table.tableArn],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...partitions] }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));
  items(PROVIDER_WORKER_COMPANY_ACTIONS, PROVIDER_WORKER_COMPANY_PARTITIONS);
  items(PROVIDER_WORKER_TEST_ACTIONS, PROVIDER_WORKER_WRITE_PARTITIONS);
  providerWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: PROVIDER_WORKER_READ_PREFIXES.map(prefix => data.workspace.arnForObjects(`${prefix}*`)) }));
  providerWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: PROVIDER_WORKER_WRITE_PREFIXES.map(prefix => data.workspace.arnForObjects(`${prefix}*`)) }));
  // A job not due yet goes back to the Outbox with a delay; the mapping receives and deletes (granted by it).
  providerWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [outboxArn] }));
  const outbox = sqs.Queue.fromQueueAttributes(scope, 'OutboxConsumed', { queueArn: outboxArn, queueUrl: data.outbox.queueUrl });
  providerWorker.addEventSource(new sources.SqsEventSource(outbox, {
    batchSize: PROVIDER_WORKER.batchSize, reportBatchItemFailures: true, maxConcurrency: RESERVED_CONCURRENCY.providerWorker,
  }));

  // A run that threw is a batch failure, not a Lambda error: both count. Matched on the worker's JSON log lines.
  const workerLog = (id: string, name: string, msg: string) => new logs.MetricFilter(scope, id, {
    logGroup: providerWorkerLogs, metricNamespace: `${METRIC_NAMESPACE}/${stage}`, metricName: name, metricValue: '1',
    filterPattern: logs.FilterPattern.stringValue('$.msg', '=', msg),
  }).metric({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM });
  const workerFailures = workerLog('ProviderWorkerRunFailedFilter', 'ProviderWorkerRunFailed', 'worker.run_failed');
  const lastLine = workerLog('ProviderWorkerLastLineFilter', 'ProviderWorkerLastLine', 'worker.last_line_invariant');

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
    alarm('WebhookDeliveryErrors', 'webhook-delivery-errors', {
      metric: webhook.metricErrors({ period: Duration.minutes(5) }), threshold: 1, evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: controlla errori e timeout della consegna webhook. EN: inspect delivery worker errors and timeouts.',
    }),
    alarm('WebhookDeliveryThrottles', 'webhook-delivery-throttles', {
      metric: webhook.metricThrottles({ period: Duration.minutes(5) }), threshold: 1, evaluationPeriods: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: controlla la coda dei webhook e la concorrenza. EN: inspect the webhook queue and reserved concurrency.',
    }),
    alarm('WebhookDeliveriesDeadLettersDepth', 'webhook-deliveries-dead-letters', {
      metric: depth(deliveriesDlq), threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: controlla le chiavi di consegna nella coda degli errori webhook. EN: inspect delivery keys in the webhook dead-letter queue.',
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
    alarm('ProviderWorkerErrors', 'provider-worker-errors', {
      metric: new cloudwatch.MathExpression({ expression: 'errors + failed', usingMetrics: { errors: providerWorker.metricErrors({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM }), failed: workerFailures }, period: Duration.minutes(5) }), threshold: 1, evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: il provider worker fallisce (un job della Outbox è tornato in coda; dopo 5 ricezioni va in OutboxDeadLetters); leggi ProviderWorkerLogs (worker.run_failed, worker.last_line_invariant). EN: the provider worker fails (an Outbox job went back to the queue; after 5 receives it reaches OutboxDeadLetters); read ProviderWorkerLogs (worker.run_failed, worker.last_line_invariant).',
    }),
    // SEC-03: a prepared file that does not match its invoice is never sent, and an operator is told at once.
    alarm('ProviderWorkerLastLine', 'provider-worker-last-line', {
      metric: lastLine, threshold: 1, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      alarmDescription: 'IT: l\'invariante dell\'ultima riga (SEC-03) ha bloccato un invio: il file preparato non corrisponde alla fattura (emittente, numero, data, modalità o impronta); leggi worker.last_line_invariant in ProviderWorkerLogs (job e controlli falliti); la fattura è transmission_failed con operator_alarm e non si può reinviare finché un operatore non decide. EN: the last-line invariant (SEC-03) stopped a send: the prepared file does not match its invoice (issuer, number, date, mode or digest); read worker.last_line_invariant in ProviderWorkerLogs (the job and the failed checks); the invoice is transmission_failed with operator_alarm and cannot be sent again until an operator decides.',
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
  new CfnOutput(scope, 'ProviderWorkerFunctionName', { value: providerWorker.functionName });
  new CfnOutput(scope, 'StreamFailuresQueueUrl', { value: streamFailures.queueUrl });
  new CfnOutput(scope, 'WebhookDeliveriesQueueUrl', { value: deliveries.queueUrl });
  return { router, scheduler: schedulerFunction, providerWorker, providerCode, streamFailures, deliveries, deliveriesDlq };
}
