/** Separate opt-in stack. Never part of the default application synthesis or a routine release. */
import { App, CfnOutput, Duration, RemovalPolicy, Stack, Tags,
  aws_cloudwatch as cw, aws_cloudwatch_actions as actions, aws_iam as iam, aws_lambda as lambda,
  aws_logs as logs, aws_sns as sns, aws_sqs as sqs } from 'aws-cdk-lib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSelfieNotice } from './legal.js';

export interface WorkerSettings {
  stage: 'dev' | 'prod';
  account: string;
  inbox: string;
  trustBucket: string;
  authoritySha256: string;
  issuerSha256: string[];
  secretArn: string;
  returnUrl: string;
}

export function identityWorkers(app: App, cfg: WorkerSettings, code: { certificate: lambda.Code; broker: lambda.Code }, legalDirectory?: string) {
  const { stage, account, inbox, trustBucket, authoritySha256, issuerSha256, secretArn, returnUrl } = cfg;
  const region = 'eu-south-1';
  const pin = /^[a-f0-9]{64}$/;
  if (!['prod', 'dev'].includes(stage) || !/^\d{12}$/.test(account)
    || !new RegExp('^openfatture-' + stage + '-app-vatreviewinbox[a-f0-9]{8}-[a-z0-9]{6,20}$').test(inbox)
    || !new RegExp('^openfatture-' + stage + '-identity-trust-[a-z0-9]{6,20}$').test(trustBucket)
    || !new RegExp('^arn:aws:secretsmanager:' + region + ':' + account + ':secret:openfatture/' + stage + '/identity-[a-zA-Z0-9]{6}$').test(secretArn)
    || !pin.test(authoritySha256) || !Array.isArray(issuerSha256) || !issuerSha256.length || issuerSha256.length > 12
    || !issuerSha256.every(p => pin.test(p)) || issuerSha256.includes(authoritySha256)
    || !(stage === 'prod' ? returnUrl === 'https://openfatture.com/' : /^https:\/\/[a-z0-9.-]+\/$/.test(returnUrl))) {
    throw new Error('Review the isolated identity settings. Use a dedicated notice, trust store, inbox and restricted secret');
  }
  if (stage === 'prod') assertSelfieNotice(legalDirectory);
  const stack = new Stack(app, 'Openfatture-' + stage + '-Verification', { env: { account, region }, terminationProtection: true });
  Tags.of(stack).add('Application', 'openfatture');
  Tags.of(stack).add('Environment', stage);
  const prefix = 'openfatture-' + stage + '-identity-';
  const alarms = sns.Topic.fromTopicArn(stack, 'Alarms', 'arn:aws:sns:' + region + ':' + account + ':openfatture-' + stage + '-alarms');
  function alarm(id: string, metric: cw.IMetric) {
    const rule = new cw.Alarm(stack, id, { metric, threshold: 1, evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, treatMissingData: cw.TreatMissingData.NOT_BREACHING });
    rule.addAlarmAction(new actions.SnsAction(alarms));
  }
  function worker(name: 'certificate' | 'check', source: lambda.Code, variables: Record<string, string>) {
    const functionName = prefix + name;
    const logGroup = new logs.LogGroup(stack, name + 'Logs', {
      logGroupName: '/aws/lambda/' + functionName, retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.RETAIN,
    });
    const fn = new lambda.Function(stack, name, { functionName, code: source, logGroup, architecture: lambda.Architecture.X86_64,
      runtime: lambda.Runtime.PYTHON_3_12, handler: name === 'check' ? 'broker.handler' : 'certificate.handler',
      memorySize: name === 'check' ? 512 : 2048, timeout: Duration.seconds(name === 'check' ? 17 : 10),
      reservedConcurrentExecutions: name === 'check' ? 5 : 3, tracing: lambda.Tracing.DISABLED,
      environment: { ...variables, ACCOUNT: account, STAGE: stage },
      currentVersionOptions: { removalPolicy: RemovalPolicy.RETAIN },
    });
    alarm(name + 'Errors', fn.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }));
    alarm(name + 'Throttles', fn.metricThrottles({ period: Duration.minutes(5), statistic: 'Sum' }));
    const filter = new logs.MetricFilter(stack, name + 'Unavailable', { logGroup, filterPattern: logs.FilterPattern.literal('"IdentityServiceUnavailable"'),
      metricName: functionName + '-unavailable', metricNamespace: 'OpenFatture', metricValue: '1' });
    alarm(name + 'UnavailableAlarm', filter.metric({ period: Duration.minutes(5), statistic: 'Sum' }));
    return fn;
  }
  const certificate = worker('certificate', code.certificate, {
    INBOX: inbox, TRUST_BUCKET: trustBucket, AUTHORITY_SHA256: authoritySha256, ISSUER_SHA256: issuerSha256.join(','),
  });
  certificate.addToRolePolicy(new iam.PolicyStatement({
    actions: ['s3:GetObject'], resources: ['arn:aws:s3:::' + inbox + '/proof/vfy_*/certificate',
      'arn:aws:s3:::' + trustBucket + '/identity/authority.der', 'arn:aws:s3:::' + trustBucket + '/identity/current.crl'],
    conditions: { StringEquals: { 's3:ResourceAccount': account } },
  }));
  const common = { encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true,
    removalPolicy: RemovalPolicy.RETAIN, retentionPeriod: Duration.days(14) };
  const failed = new sqs.Queue(stack, 'CleanupFailures', common);
  const queue = new sqs.Queue(stack, 'Cleanup', { ...common, visibilityTimeout: Duration.minutes(5),
    deadLetterQueue: { queue: failed, maxReceiveCount: 20 } });
  alarm('RedactionFailed', failed.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: 'Maximum' }));
  const version = certificate.currentVersion;
  const broker = worker('check', code.broker, { CERTIFICATE_ARN: version.functionArn, PROVIDER_SECRET: secretArn,
    CLEANUP_QUEUE: queue.queueUrl, CLEANUP_ARN: queue.queueArn, RETURN_URL: returnUrl });
  broker.addToRolePolicy(new iam.PolicyStatement({ actions: ['secretsmanager:GetSecretValue'], resources: [secretArn] }));
  broker.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [version.functionArn] }));
  queue.grantSendMessages(broker);
  const consume = queue.grantConsumeMessages(broker);
  const published = broker.currentVersion;
  const mapping = new lambda.EventSourceMapping(stack, 'CleanupConsumer', { target: published, eventSourceArn: queue.queueArn,
    batchSize: 1, reportBatchItemFailures: true, maxConcurrency: 2 });
  mapping.node.addDependency(consume);
  new CfnOutput(stack, 'ReviewIdentityVersion', { value: published.version });
  return stack;
}

// An operator supplies the reviewed, private configuration and previously built ZIPs. No provider
// credential value, user material, example signer or live deployment context is embedded here.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = new App();
  const settings = process.env.OPENFATTURE_VERIFICATION_CONFIG;
  const assets = process.env.OPENFATTURE_VERIFICATION_BUILD;
  if (!settings || !assets) throw new Error('Supply reviewed verification configuration and packaged functions');
  identityWorkers(app, JSON.parse(readFileSync(settings, 'utf8')), {
    certificate: lambda.Code.fromAsset(path.join(assets, 'certificate.zip')),
    broker: lambda.Code.fromAsset(path.join(assets, 'broker.zip')),
  });
  app.synth();
}
