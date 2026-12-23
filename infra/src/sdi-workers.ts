import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AssetHashType, CfnOutput, DockerImage, Duration, RemovalPolicy, type Stack,
  aws_cloudwatch as cw, aws_iam as iam, aws_lambda as lambda, aws_lambda_event_sources as sources,
  aws_logs as logs, aws_secretsmanager as secrets, aws_sqs as sqs, type aws_sns as sns,
} from 'aws-cdk-lib';
import { Construct } from 'constructs';
import type { DataStack } from './data-stack.js';
import { GATED_CONTEXT_METADATA } from './protected.js';
import { METRIC_NAMESPACE, notify, RESERVED_CONCURRENCY } from './operations.js';
import type { SdiIngress } from './sdi-production-gateway.js';

const sourcesDirectory = fileURLToPath(new URL('../../apps/sdi-signature/src', import.meta.url));
export function compileVerifier(outputDir: string) {
  execFileSync('javac', ['-source', '17', '-target', '17', '-proc:none', '-g:none', '-encoding', 'UTF-8',
    '-d', outputDir, path.join(sourcesDirectory, 'SdiSignature.java')], { stdio: 'inherit' });
}

export function productionSdiWorkers(scope: Stack, props: {
  api: lambda.Function; worker: lambda.Function; data: DataStack; topic: sns.ITopic; ingress: SdiIngress; code: lambda.Code;
  verifierCode?: lambda.Code;
}) {
  const { api, worker, data, topic, ingress, code } = props;
  const { config, providerContext, bucket, key, queue, deadLetters } = ingress;
  scope.templateOptions.metadata = { ...scope.templateOptions.metadata, [GATED_CONTEXT_METADATA]: {
    sdiProduction: true, sdiTransmitter: config.transmitter, sdiClientSha256: config.clientPin,
    sdiProdPeerSha256: config.peerPins.join(','), sdiRecipientCode: config.recipientCode ?? 'unassigned',
  } };
  const log = (id: string) => new logs.LogGroup(scope, id + 'Logs', {
    retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN,
  });
  const verifier = new lambda.Function(scope, 'SdiSignature', {
    description: 'Validate the signed B2B receipt under the production Agenzia delle Entrate authority',
    handler: 'SdiSignature::handleRequest', runtime: lambda.Runtime.JAVA_21, architecture: lambda.Architecture.ARM_64,
    code: props.verifierCode ?? lambda.Code.fromAsset(sourcesDirectory, {
      assetHashType: AssetHashType.OUTPUT, bundling: { image: DockerImage.fromRegistry('local-bundling-only'),
        local: { tryBundle: out => { compileVerifier(out); return true; } } },
    }),
    memorySize: 1024, timeout: Duration.seconds(15), reservedConcurrentExecutions: RESERVED_CONCURRENCY.sdiSignature, logGroup: log('SdiSignature'),
  });
  // CloudFormation creates an empty container only. A separate local bootstrap checks the certificate and matching key.
  const credential = new secrets.CfnSecret(new Construct(scope, 'SdiClient'), 'Resource', {
    name: 'openfatture/prod/sdicoop-client', description: 'OpenFatture production SdICoop mTLS client, sender only',
  });
  credential.applyRemovalPolicy(RemovalPolicy.RETAIN);
  const environment = { TABLE_NAME: data.table.tableName, NODE_ENV: 'production', SDI_STAGE: 'prod', WORKSPACE_BUCKET: data.workspace.bucketName };
  const base = { code, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 1024 };
  const senderLogs = log('SdiSender');
  const sender = new lambda.Function(scope, 'SdiSender', {
    ...base, handler: 'index.liveHandler', timeout: Duration.seconds(45), logGroup: senderLogs, reservedConcurrentExecutions: RESERVED_CONCURRENCY.sdiSender,
    description: 'Dispatch a fenced live job once to SdICoop RiceviFile',
    environment: { ...environment, SDI_TRANSMITTER: config.transmitter, SDI_DIRECT_ENABLED: 'true',
      SDI_CLIENT_SECRET_ARN: credential.ref, SDI_CLIENT_SHA256: config.clientPin.split('@')[0] },
  });
  const consumerLogs = log('SdiReceipts');
  const consumer = new lambda.Function(scope, 'SdiReceipts', {
    ...base, handler: 'index.receiptHandler', timeout: Duration.seconds(60), logGroup: consumerLogs, reservedConcurrentExecutions: RESERVED_CONCURRENCY.sdiReceipts,
    description: 'Route production SdI deliveries, archive evidence and reconcile authenticated outcomes',
    environment: { ...environment, SDI_INBOX_BUCKET: bucket.bucketName, SDI_PROVIDER_CONTEXT: providerContext, SDI_SIGNATURE_FUNCTION: verifier.functionName,
      SDI_PROD_PEER_SHA256: config.peerPins.join(','), FISCAL_ARCHIVE_BUCKET: data.fiscalArchive.bucketName,
      ...(config.recipientCode ? { SDI_RECIPIENT_CODE: config.recipientCode } : {}) },
  });
  sender.addToRolePolicy(new iam.PolicyStatement({ actions: ['secretsmanager:GetSecretValue'], resources: [credential.ref] }));
  new secrets.CfnResourcePolicy(scope, 'SdiClientPolicy', {
    secretId: credential.ref, blockPublicPolicy: true, resourcePolicy: { Version: '2012-10-17', Statement: [{
      Sid: 'OnlySdiSenderReads', Effect: 'Deny', Principal: '*', Action: 'secretsmanager:GetSecretValue',
      Resource: '*', Condition: { ArnNotEquals: { 'aws:PrincipalArn': sender.role!.roleArn } },
    }] },
  });
  for (const fn of [sender, consumer]) {
    const table = (actions: string[], partitions: string[]) => fn.addToRolePolicy(new iam.PolicyStatement({
      actions, resources: [data.table.tableArn], conditions: {
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions }, Null: { 'dynamodb:LeadingKeys': 'false' },
      },
    }));
    const company = 'CMP#cmp_' + '?'.repeat(26);
    table(['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'], [company, 'VATCLAIM#IT*']);
    table(['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'], [company + '#live']);
    table(['dynamodb:GetItem', 'dynamodb:PutItem'], ['SDIID#sdicoop#prod#*', 'PREF#sdicoop#prod#*', ...(fn === consumer ? ['SDIID#sdicoop_in#prod#*'] : [])]);
    table(fn === sender ? ['dynamodb:GetItem', 'dynamodb:PutItem'] : ['dynamodb:GetItem'], ['FNAME#IT' + config.transmitter + '#*']);
    fn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['kms:Decrypt', 'kms:Encrypt', 'kms:GenerateDataKey', 'kms:DescribeKey'], resources: [data.encryptionKey.keyArn],
      conditions: { StringEquals: { 'kms:ViaService': ['s3.' + scope.region + '.amazonaws.com', 'dynamodb.' + scope.region + '.amazonaws.com'] } },
    }));
  }
  sender.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: ['renders/*', 'prepared/*'].map(k => data.workspace.arnForObjects(k)) }));
  sender.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [data.workspace.arnForObjects('prepared/*')], conditions: { Null: { 's3:if-none-match': 'false' } } }));
  const prefix = 'prod/' + providerContext + '/';
  consumer.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [
    data.workspace.arnForObjects('prepared/*'), bucket.arnForObjects(prefix + '*/manifest.json'), bucket.arnForObjects(prefix + '*/attachments/*'),
  ] }));
  consumer.addToRolePolicy(new iam.PolicyStatement({
    actions: ['kms:Decrypt'], resources: [key.keyArn], conditions: {
      StringEquals: { 'kms:ViaService': 's3.' + scope.region + '.amazonaws.com' },
      StringLike: { 'kms:EncryptionContext:aws:s3:arn': bucket.arnForObjects(prefix + '*') },
    },
  }));
  const fiscal = ['received', 'issued', 'receipts', 'rejected'].map(kind => data.fiscalArchive.arnForObjects('sdi/' + kind + '/*'));
  const allFiscal = [...fiscal, data.fiscalArchive.arnForObjects('sdi/metadata/*')];
  consumer.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:GetObjectRetention', 's3:PutObjectRetention'], resources: allFiscal }));
  consumer.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: allFiscal,
    conditions: { Null: { 's3:if-none-match': 'false' }, StringEquals: { 's3:object-lock-mode': 'GOVERNANCE' } } }));
  // Only authenticated reads of the tenant's original MT and XML. The consumer remains the sole archive writer.
  api.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: allFiscal }));
  api.addEnvironment('FISCAL_ARCHIVE_BUCKET', data.fiscalArchive.bucketName);
  api.addEnvironment('SDI_DIRECT_ENABLED', 'true');
  api.addEnvironment('SDI_STAGE', 'prod');
  if (config.recipientCode) api.addEnvironment('SDI_RECIPIENT_CODE', config.recipientCode);
  worker.addEnvironment('SDI_SENDER_FUNCTION', sender.functionName);
  sender.grantInvoke(worker);
  verifier.grantInvoke(consumer);
  // Import the queue as a consumer to keep all grants in App. The gateway never depends on App.
  const source = sqs.Queue.fromQueueAttributes(scope, 'SdiReceiptSource', { queueArn: queue.queueArn, queueUrl: queue.queueUrl });
  consumer.addEventSource(new sources.SqsEventSource(source, { batchSize: 1, reportBatchItemFailures: true, maxConcurrency: RESERVED_CONCURRENCY.sdiReceipts }));

  const period = Duration.minutes(5);
  const alarm = (id: string, metric: cw.IMetric, description: string, threshold = 1) => new cw.Alarm(scope, id, {
    metric, alarmDescription: description, evaluationPeriods: 1, threshold, comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cw.TreatMissingData.NOT_BREACHING,
  });
  const count = (id: string, logGroup: logs.ILogGroup, filter: string) => {
    const metricName = 'Production' + id;
    new logs.MetricFilter(scope, id + 'Count', { logGroup, metricNamespace: METRIC_NAMESPACE, metricName, filterPattern: logs.FilterPattern.literal(filter), metricValue: '1' });
    return new cw.Metric({ namespace: METRIC_NAMESPACE, metricName, statistic: 'Sum', period });
  };
  notify(topic,
    alarm('SdiReceiptDeadLetters', deadLetters.metricApproximateNumberOfMessagesVisible({ period, statistic: 'Maximum' }), 'IT: ispeziona la coda SdI prima di riprodurre le consegne. EN: inspect the production receipt DLQ before redrive.'),
    alarm('SdiQueueAge', queue.metricApproximateAgeOfOldestMessage({ period, statistic: 'Maximum' }), 'IT: controlla il ritardo nella coda SdI. EN: check the age of queued SdI receipts.', 600),
    alarm('SdiSenderErrors', sender.metricErrors({ period }), 'IT: controlla gli invii SdI senza ritrasmettere. EN: inspect sender failures without resubmitting.'),
    alarm('SdiReceiptErrors', consumer.metricErrors({ period }), 'IT: leggi SdiReceiptsLogs per gli errori. EN: inspect the receipt consumer.'),
    alarm('SdiVerifierErrors', verifier.metricErrors({ period }), 'IT: controlla le firme SdI. EN: check the signature service.'),
    alarm('SdiHeld', count('SdiHeld', senderLogs, '{ ($.event = "sdicoop.preflight_failed") || ($.event = "sdicoop.unknown_result") }'), 'IT: controlla gli invii da riconciliare. EN: check the transmission and never blindly resend.'),
    alarm('SdiQuarantine', count('SdiQuarantine', consumerLogs, '{ $.event = "sdicoop.quarantined" }'), 'IT: controlla la consegna sospesa. EN: inspect the quarantined delivery.'),
    alarm('SdiIngressFault', new cw.Metric({ namespace: METRIC_NAMESPACE, metricName: ingress.faultMetric, period, statistic: 'Sum' }), 'IT: controlla il canale SOAP. EN: inspect the production SOAP fault category.'),
    new cw.Alarm(scope, 'SdiIngressHealth', {
      metric: ingress.target.metrics.healthyHostCount({ statistic: 'Minimum', period }),
      threshold: 1, evaluationPeriods: 2, comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cw.TreatMissingData.BREACHING, alarmDescription: 'IT: controlla i ricevitori SdI su ECS. EN: check the unhealthy SdI receivers in ECS.',
    }),
  );
  new CfnOutput(scope, 'SdiSenderFunctionName', { value: sender.functionName });
  new CfnOutput(scope, 'SdiReceiptFunctionName', { value: consumer.functionName });
  new CfnOutput(scope, 'SdiSignatureFunctionName', { value: verifier.functionName });
  new CfnOutput(scope, 'SdiClientSecretArn', { value: credential.ref });
}
