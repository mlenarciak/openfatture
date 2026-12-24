import {
  CfnOutput, Duration, type Stack, aws_cloudwatch as cloudwatch, type aws_cognito as cognito, aws_iam as iam, aws_logs as logs,
  aws_scheduler as scheduler, aws_scheduler_targets as targets, type aws_lambda as lambda, type aws_sns as sns,
} from 'aws-cdk-lib';
import { METRIC_NAMESPACE, notify } from './operations.js';
import { WORK_SHARDS } from '../../apps/api/src/repo/keys.js';

export interface NotificationChannel {
  pool: cognito.IUserPool;
  domain: string;
  configurationSet: string;
}

export function scheduleAlerts(scope: Stack, { stage, topic, fn, logGroup, tableArn, channel }: {
  stage: string; topic: sns.ITopic; fn: lambda.Function; logGroup: logs.LogGroup; tableArn: string; channel: NotificationChannel;
}) {
  const grant = (resource: string, actions: string[], partitions: string[]) => fn.addToRolePolicy(new iam.PolicyStatement({
    actions, resources: [resource],
    conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }));
  const root = 'CMP#cmp_' + '?'.repeat(26);
  const modes = [root + '#test', root + '#live'];
  const read = ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'];
  grant(tableArn, read, [root]);
  grant(tableArn, [...read, 'dynamodb:Query'], modes);
  grant(tableArn + '/index/gsi2', ['dynamodb:Query'], Array.from({ length: WORK_SHARDS }, (_, i) => 'WHALERT#' + i));
  // Allow transactional status updates only. Include key attributes for the table and both indexes.
  fn.addToRolePolicy(new iam.PolicyStatement({
    actions: ['dynamodb:UpdateItem'], resources: [tableArn],
    conditions: {
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': modes },
      'ForAllValues:StringEquals': { 'dynamodb:Attributes': [
        'pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'alert_revision', 'last_checked_at', 'next_check_at',
        'last_attempted_at', 'last_result', 'verification_pending', 'seen',
      ] },
      Null: { 'dynamodb:LeadingKeys': 'false', 'dynamodb:Attributes': 'false' },
      StringEquals: { 'dynamodb:EnclosingOperation': 'TransactWriteItems' },
      StringEqualsIfExists: { 'dynamodb:ReturnValues': 'NONE' },
    },
  }));
  fn.addToRolePolicy(new iam.PolicyStatement({
    actions: ['cognito-idp:AdminGetUser'], resources: [channel.pool.userPoolArn],
  }));
  fn.addToRolePolicy(new iam.PolicyStatement({
    actions: ['ses:SendEmail'],
    resources: [scope.formatArn({ service: 'ses', resource: 'identity', resourceName: channel.domain }),
      scope.formatArn({ service: 'ses', resource: 'configuration-set', resourceName: channel.configurationSet })],
    conditions: { StringEquals: { 'ses:FromAddress': 'no-reply@' + channel.domain } },
  }));

  new scheduler.Schedule(scope, 'WebhookAlertsTick', {
    description: 'OpenFatture check opted-in owners for webhook outages',
    schedule: scheduler.ScheduleExpression.rate(Duration.minutes(15)),
    target: new targets.LambdaInvoke(fn, {
      input: scheduler.ScheduleTargetInput.fromObject({ scheduled: scheduler.ContextAttribute.scheduledTime }),
      retryAttempts: 0, maxEventAge: Duration.minutes(5),
    }),
  });
  const metric = (name: string, pattern: logs.JsonPattern, metricValue: string) => new logs.MetricFilter(scope, name + 'Filter', {
    logGroup, metricNamespace: `${METRIC_NAMESPACE}/${stage}`, metricName: name, metricValue,
    filterPattern: logs.FilterPattern.all(logs.FilterPattern.stringValue('$.msg', '=', 'webhook_alerts.tick'), pattern),
  });
  const stopped = metric('WebhookAlertsStopped', logs.FilterPattern.booleanValue('$.stopped', true), '1');
  const uncertain = metric('WebhookAlertsUnconfirmed', logs.FilterPattern.numberValue('$.unconfirmed', '>', 0), '$.unconfirmed');
  const base = { threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING };
  const sum = { period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM };
  const prefix = `openfatture-${stage}-webhook-alerts-`;
  notify(topic,
    new cloudwatch.Alarm(scope, 'WebhookAlertsErrors', {
      ...base, alarmName: prefix + 'errors', metric: fn.metricErrors(sum),
      alarmDescription: 'IT: controlla WebhookAlertsLogs e gli accessi a Cognito e DynamoDB. EN: check WebhookAlertsLogs, Cognito and DynamoDB permissions.',
    }),
    new cloudwatch.Alarm(scope, 'WebhookAlertsMissedRun', {
      ...base, alarmName: prefix + 'missed-run', metric: fn.metricInvocations({ ...sum, period: Duration.minutes(30) }),
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD, treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      alarmDescription: 'IT: controlla WebhookAlertsTick e la concorrenza riservata. EN: inspect WebhookAlertsTick and reserved concurrency.',
    }),
    new cloudwatch.Alarm(scope, 'WebhookAlertsBacklog', {
      ...base, alarmName: prefix + 'backlog', metric: stopped.metric({ ...sum, period: Duration.minutes(30) }), threshold: 2,
      alarmDescription: 'IT: controlla la durata delle ultime esecuzioni. EN: inspect worker duration for interrupted checks.',
    }),
    new cloudwatch.Alarm(scope, 'WebhookAlertsUncertain', {
      ...base, alarmName: prefix + 'unconfirmed', metric: uncertain.metric(sum),
      alarmDescription: 'IT: controlla lo stato di SES senza ripetere gli invii. EN: check SES service health without replaying mail.',
    }),
  );
  new CfnOutput(scope, 'WebhookAlertsFunctionName', { value: fn.functionName });
}
