import { Duration, RemovalPolicy, Stack, type StackProps, aws_cognito as cognito, aws_dynamodb as dynamodb, aws_iam as iam, aws_kms as kms, aws_s3 as s3, aws_sqs as sqs } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { assertStackPrefix, dataKeyLogGroupNamePatterns, type Stage } from './log-groups.js';

interface DataStackProps extends StackProps {
  /** Scopes the DataKey's CloudWatch Logs statement to this stage's log groups; the stack must be named `Openfatture-<stage>-…`. */
  stage: Stage;
}

export class DataStack extends Stack {
  readonly table: dynamodb.Table;
  readonly artifacts: s3.Bucket;
  readonly outbox: sqs.Queue;
  readonly outboxDlq: sqs.Queue;
  readonly userPool: cognito.UserPool;
  readonly encryptionKey: kms.Key;
  /** The stage whose log groups the DataKey admits; ApplicationStack checks that it matches its own. */
  readonly stage: Stage;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    assertStackPrefix(this.stackName, props.stage, 'DataStack');
    this.stage = props.stage;
    this.encryptionKey = new kms.Key(this, 'DataKey', { enableKeyRotation: true, removalPolicy: RemovalPolicy.RETAIN, description: 'Openfatture data encryption' });
    // CloudWatch Logs may use the key only for this stage's log groups, matched by name so that the policy needs
    // no reference to another stack and no retained log group is renamed (ARCH-08, ADR-0027).
    this.encryptionKey.addToResourcePolicy(new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal(`logs.${this.region}.amazonaws.com`)],
      actions: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'], resources: ['*'],
      conditions: { ArnLike: { 'kms:EncryptionContext:aws:logs:arn': dataKeyLogGroupNamePatterns(props.stage).map(name => `arn:${this.partition}:logs:${this.region}:${this.account}:log-group:${name}`) } },
    }));
    this.table = new dynamodb.Table(this, 'Ledger', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.encryptionKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.artifacts = new s3.Bucket(this, 'Artifacts', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, versioned: true,
      encryption: s3.BucketEncryption.KMS, encryptionKey: this.encryptionKey, bucketKeyEnabled: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.outboxDlq = new sqs.Queue(this, 'OutboxDeadLetters', {
      retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey, enforceSSL: true, removalPolicy: RemovalPolicy.RETAIN,
    });
    this.outbox = new sqs.Queue(this, 'Outbox', {
      visibilityTimeout: Duration.minutes(3), retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.KMS, encryptionMasterKey: this.encryptionKey,
      enforceSSL: true, deadLetterQueue: { queue: this.outboxDlq, maxReceiveCount: 5 },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.userPool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: false, signInAliases: { email: true },
      autoVerify: { email: true }, accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      mfa: cognito.Mfa.OPTIONAL, mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: { minLength: 14, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: true, tempPasswordValidity: Duration.days(3) },
      removalPolicy: RemovalPolicy.RETAIN,
    });
  }
}
