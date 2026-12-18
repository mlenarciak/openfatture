import {
  CfnOutput, Duration, RemovalPolicy, type Stack, aws_ec2 as ec2, aws_ecs as ecs,
  aws_elasticloadbalancingv2 as elbv2, aws_iam as iam, aws_kms as kms, aws_logs as logs,
  aws_s3 as s3, aws_sqs as sqs,
} from 'aws-cdk-lib';
import type { SdiProductionConfig } from './sdi-gateway-config.js';

export interface SdiIngress {
  config: SdiProductionConfig;
  providerContext: string;
  bucket: s3.IBucket;
  key: kms.IKey;
  queue: sqs.IQueue;
  deadLetters: sqs.IQueue;
  target: elbv2.ApplicationTargetGroup;
  alb: elbv2.ApplicationLoadBalancer;
  faultMetric: string;
}

/** Separate ECS service, task role, firewall, inbox key, bucket and queue. No access to the ledger or sender. */
export function productionGateway(scope: Stack, props: {
  config: SdiProductionConfig; providerContext: string; hostname: string; cluster: ecs.Cluster; image: ecs.ContainerImage;
  alb: elbv2.ApplicationLoadBalancer; listener: elbv2.ApplicationListener; ingressGroup: ec2.SecurityGroup;
}): SdiIngress {
  const { config, providerContext, listener, ingressGroup, cluster } = props;
  const group = new ec2.SecurityGroup(scope, 'ProductionReceiverGroup', {
    vpc: cluster.vpc, allowAllOutbound: false, description: 'SdI production ingress from the verified ALB only',
  });
  ingressGroup.addEgressRule(group, ec2.Port.tcp(8080), 'Production SOAP and health');
  group.addIngressRule(ingressGroup, ec2.Port.tcp(8080), 'Verified ALB only');
  group.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'S3, SQS, ECR and CloudWatch HTTPS');
  const key = new kms.Key(scope, 'ProductionInboxKey', { enableKeyRotation: true, removalPolicy: RemovalPolicy.RETAIN, description: 'OpenFatture production SdI receiver' });
  const bucket = new s3.Bucket(scope, 'ProductionInbox', {
    encryption: s3.BucketEncryption.KMS, encryptionKey: key, bucketKeyEnabled: false,
    enforceSSL: true, objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, versioned: true, removalPolicy: RemovalPolicy.RETAIN,
    lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
  });
  const options = { encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, retentionPeriod: Duration.days(14), removalPolicy: RemovalPolicy.RETAIN };
  const deadLetters = new sqs.Queue(scope, 'ProductionDeadLetters', options);
  const queue = new sqs.Queue(scope, 'ProductionReceipts', {
    ...options, visibilityTimeout: Duration.seconds(360), deadLetterQueue: { queue: deadLetters, maxReceiveCount: 5 },
  });
  const groupLogs = new logs.LogGroup(scope, 'ProductionReceiverLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.RETAIN });
  const faultMetric = 'ProductionSdiIngressFault';
  new logs.MetricFilter(scope, 'ProductionReceiverFaultCount', {
    logGroup: groupLogs, metricNamespace: 'OpenFatture', metricName: faultMetric,
    filterPattern: logs.FilterPattern.literal('{ $.event = "sdi.prod_fault" }'), metricValue: '1',
  });
  const task = new ecs.FargateTaskDefinition(scope, 'ProductionReceiverTask', {
    cpu: 256, memoryLimitMiB: 512,
    runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
  });
  const prefix = bucket.arnForObjects('prod/' + providerContext + '/*');
  task.addToTaskRolePolicy(new iam.PolicyStatement({
    actions: ['s3:PutObject'], resources: [prefix],
    conditions: {
      Null: { 's3:if-none-match': 'false' },
      StringEquals: { 's3:x-amz-server-side-encryption': 'aws:kms', 's3:x-amz-server-side-encryption-aws-kms-key-id': key.keyArn },
    },
  }));
  task.addToTaskRolePolicy(new iam.PolicyStatement({
    actions: ['kms:GenerateDataKey', 'kms:Decrypt'], resources: [key.keyArn],
    conditions: { StringEquals: { 'kms:ViaService': 's3.' + scope.region + '.amazonaws.com' }, StringLike: { 'kms:EncryptionContext:aws:s3:arn': prefix } },
  }));
  task.addToTaskRolePolicy(new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [queue.queueArn] }));
  const container = task.addContainer('ProductionReceiver', {
    image: props.image, readonlyRootFilesystem: true, privileged: false, user: '1000:1000', versionConsistency: ecs.VersionConsistency.ENABLED,
    logging: ecs.LogDrivers.awsLogs({ logGroup: groupLogs, streamPrefix: 'receiver', mode: ecs.AwsLogDriverMode.NON_BLOCKING }),
    environment: {
      NODE_ENV: 'production', PORT: '8080', AWS_REGION: scope.region, SDI_PROXY_MODE: 'alb', SDI_ENVIRONMENT: 'prod',
      SDI_ARTIFACTS_BUCKET: bucket.bucketName, SDI_KMS_KEY_ID: key.keyArn, SDI_PROVIDER_CONTEXT: providerContext,
      SDI_PROD_PEER_SHA256: config.peerPins.join(','), SDI_RECEIPT_QUEUE: queue.queueUrl,
    },
    portMappings: [{ containerPort: 8080, protocol: ecs.Protocol.TCP }], stopTimeout: Duration.seconds(30),
  });
  const service = new ecs.FargateService(scope, 'ProductionReceiverService', {
    cluster, taskDefinition: task, desiredCount: 2, assignPublicIp: true, vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
    securityGroups: [group], platformVersion: ecs.FargatePlatformVersion.VERSION1_4, circuitBreaker: { rollback: true },
    minHealthyPercent: 100, maxHealthyPercent: 200, healthCheckGracePeriod: Duration.seconds(60), enableExecuteCommand: false,
  });
  const paths = ['/prod/RicezioneFatture', '/prod/TrasmissioneFatture'];
  const target = listener.addTargets('ProductionSoapOnly', {
    port: 8080, protocol: elbv2.ApplicationProtocol.HTTP, priority: 20,
    conditions: [elbv2.ListenerCondition.httpRequestMethods(['POST']), elbv2.ListenerCondition.pathPatterns(paths)],
    targets: [service.loadBalancerTarget({ containerName: container.containerName, containerPort: 8080 })],
    healthCheck: { path: '/health', healthyHttpCodes: '200', interval: Duration.seconds(30), timeout: Duration.seconds(5), healthyThresholdCount: 2, unhealthyThresholdCount: 3 },
    deregistrationDelay: Duration.seconds(30),
  });
  new CfnOutput(scope, 'ProductionReceiverServiceName', { value: service.serviceName });
  new CfnOutput(scope, 'ProductionInboxBucket', { value: bucket.bucketName });
  new CfnOutput(scope, 'ProductionReceiptsQueue', { value: queue.queueUrl });
  new CfnOutput(scope, 'ProductionDeadLettersQueue', { value: deadLetters.queueUrl });
  new CfnOutput(scope, 'ProductionReceiveEpr', { value: 'https://' + props.hostname + paths[0] });
  new CfnOutput(scope, 'ProductionNotificationsEpr', { value: 'https://' + props.hostname + paths[1] });
  return { config, providerContext, key, bucket, queue, deadLetters, target, alb: props.alb, faultMetric };
}
