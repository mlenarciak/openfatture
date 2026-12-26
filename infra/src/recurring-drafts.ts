import {
  CfnOutput, Duration, type Stack, aws_cloudwatch as cloudwatch, aws_iam as iam, aws_logs as logs,
  aws_scheduler as scheduler, aws_scheduler_targets as targets, type aws_lambda as lambda, type aws_sns as sns,
} from 'aws-cdk-lib';
import { METRIC_NAMESPACE, notify } from './operations.js';
import { WORK_SHARDS } from '../../apps/api/src/repo/keys.js';

/** The schedule contains no tenant data. The worker discovers only existing opt-ins on the
 * current Ledger work index. It has no provider, archive, credential store or outbound queue. */
export function scheduleDrafts(scope: Stack, { stage, topic, fn, logGroup, tableArn }: {
  stage: string; topic: sns.ITopic; fn: lambda.Function; logGroup: logs.LogGroup; tableArn: string;
}) {
  const grant = (resource: string, actions: string[], partitions: string[]) => fn.addToRolePolicy(new iam.PolicyStatement({
    actions, resources: [resource],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));
  const root = 'CMP#cmp_' + '?'.repeat(26);
  // Shared records are read and fenced. Only mode data may be written or paged. Numbering
  // series are a SER# range query. The worker never increments counters or deletes records.
  grant(tableArn, ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'], [root]);
  grant(tableArn, ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem', 'dynamodb:Query', 'dynamodb:PutItem'], [root + '#test', root + '#live']);
  grant(tableArn + '/index/gsi2', ['dynamodb:Query'], Array.from({ length: WORK_SHARDS }, (_, i) => 'RECUR#' + i));

  new scheduler.Schedule(scope, 'RecurringDraftsTick', {
    description: 'OpenFatture recurring invoice drafts, recheck current Rome date',
    schedule: scheduler.ScheduleExpression.rate(Duration.minutes(15)),
    target: new targets.LambdaInvoke(fn, {
      input: scheduler.ScheduleTargetInput.fromObject({ scheduled: scheduler.ContextAttribute.scheduledTime }),
      retryAttempts: 0, maxEventAge: Duration.minutes(5),
    }),
  });
  const metric = (name: string, pattern: logs.JsonPattern, metricValue: string) => new logs.MetricFilter(scope, name + 'Filter', {
    logGroup, metricNamespace: `${METRIC_NAMESPACE}/${stage}`, metricName: name, metricValue,
    filterPattern: logs.FilterPattern.all(logs.FilterPattern.stringValue('$.msg', '=', 'recurring.tick'), pattern),
  });
  // An individual hold belongs to the owner. Page the operator on service issues only.
  metric('RecurringDraftsHeld', logs.FilterPattern.numberValue('$.held', '>', 0), '$.held');
  const stopped = metric('RecurringDraftsStopped', logs.FilterPattern.booleanValue('$.stopped', true), '1');
  const base = { threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING };
  const sum = { period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM };
  notify(topic,
    new cloudwatch.Alarm(scope, 'RecurringDraftsErrors', {
      ...base, alarmName: `openfatture-${stage}-recurring-drafts-errors`, metric: fn.metricErrors(sum),
      alarmDescription: 'IT: controlla RecurringDraftsLogs e le autorizzazioni della funzione prima del prossimo tentativo. EN: check RecurringDraftsLogs and function permissions before the next tick.',
    }),
    new cloudwatch.Alarm(scope, 'RecurringDraftsMissedRun', {
      ...base, alarmName: `openfatture-${stage}-recurring-drafts-missed-run`,
      metric: fn.metricInvocations({ ...sum, period: Duration.minutes(30) }),
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD, treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      alarmDescription: 'IT: controlla RecurringDraftsTick e la concorrenza riservata se mancano le esecuzioni. EN: check RecurringDraftsTick and reserved concurrency for missing runs.',
    }),
    new cloudwatch.Alarm(scope, 'RecurringDraftsBacklog', {
      ...base, alarmName: `openfatture-${stage}-recurring-drafts-backlog`,
      metric: stopped.metric({ ...sum, period: Duration.minutes(30) }), threshold: 2,
      alarmDescription: 'IT: leggi RecurringDraftsLogs per i controlli interrotti prima di finire. EN: read RecurringDraftsLogs for checks that stopped before completion.',
    }),
  );
  new CfnOutput(scope, 'RecurringDraftsFunctionName', { value: fn.functionName });
}
