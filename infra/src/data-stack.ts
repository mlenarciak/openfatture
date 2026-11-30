import { Duration, RemovalPolicy, Stack, type StackProps, aws_cognito as cognito, aws_dynamodb as dynamodb, aws_iam as iam, aws_kms as kms, aws_s3 as s3, aws_sqs as sqs } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { assertStackPrefix, dataKeyLogGroupNamePatterns, type Stage } from './log-groups.js';

interface DataStackProps extends StackProps {
  /** Scopes the DataKey's CloudWatch Logs statement to this stage's log groups; the stack must be named `Openfatture-<stage>-…`. */
  stage: Stage;
  /**
   * The web app's canonical origin (`https://<domainName>`), the only origin allowed to POST presigned uploads to
   * `Workspace`. Without a custom domain the bucket has no CORS rule (plan §4.9, SEC-11).
   */
  webOrigin?: string;
}

/**
 * Days after which each `Workspace` prefix expires (plan §4.9, ADR-0021). Everything there is regenerable or
 * transient and never locked: test-mode artifacts, canonical renders and prepared files (kept beyond the 12-day
 * and NS windows), imports and exports. `kyc/` is reserved and has no rule; it never holds documents.
 */
export const WORKSPACE_EXPIRY_DAYS: Readonly<Record<string, number>> = { 'test/': 90, 'renders/': 400, 'prepared/': 400, 'imports/': 30, 'downloads/': 7 };
/** Table exports expire after this many days; a noncurrent version lives one more day (plan §5.6, ADR-0021). */
export const BACKUP_EXPIRY_DAYS = 90;
/** The role that alone may bypass governance retention on `FiscalArchive`; no principal may assume it until the owner grants one. */
export const breakGlassRoleName = (stage: Stage) => `openfatture-${stage}-fiscal-archive-break-glass`;

export class DataStack extends Stack {
  readonly table: dynamodb.Table;
  readonly artifacts: s3.Bucket;
  /** Unlocked operational objects with per-prefix expiry (renders, prepared files, test artifacts, imports, exports). */
  readonly workspace: s3.Bucket;
  /** Live fiscal originals, receipts, received invoices, NS records and audit JSONL; Object Lock without default retention. */
  readonly fiscalArchive: s3.Bucket;
  /** Weekly DynamoDB table exports, expiring after 90 days. */
  readonly backups: s3.Bucket;
  /** The only principal allowed `s3:BypassGovernanceRetention` on `FiscalArchive`; nobody is granted `sts:AssumeRole` on it. */
  readonly fiscalArchiveBreakGlass: iam.Role;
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
    // `Artifacts` is frozen (it holds the version-pinned SdI TEST trust store): tenant data goes to the buckets below,
    // and the deploy preflight blocks any change to it (plan §4.9, SEC-11, infra/src/protected.ts).
    ({ workspace: this.workspace, fiscalArchive: this.fiscalArchive, backups: this.backups, breakGlass: this.fiscalArchiveBreakGlass } = this.createStorage(props));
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

  /** The three storage classes of ADR-0021, each retained, private, TLS-only and encrypted with the DataKey. */
  private createStorage(props: DataStackProps) {
    if (props.webOrigin !== undefined && !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(props.webOrigin)) {
      throw new Error('webOrigin must be https://<lower-case host>, without a path, port or trailing slash');
    }
    const common = {
      encryption: s3.BucketEncryption.KMS, encryptionKey: this.encryptionKey, bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true, removalPolicy: RemovalPolicy.RETAIN,
    } satisfies s3.BucketProps;
    const abortUploads: s3.LifecycleRule = { id: 'abort-incomplete-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) };

    const workspace = new s3.Bucket(this, 'Workspace', {
      ...common, versioned: false,
      lifecycleRules: [
        ...Object.entries(WORKSPACE_EXPIRY_DAYS).map(([prefix, days]): s3.LifecycleRule => ({ id: `expire-${prefix.slice(0, -1)}`, prefix, expiration: Duration.days(days) })),
        abortUploads,
      ],
      // Browser uploads are presigned POSTs (the policy carries content-length-range, PR-42): no other method or origin.
      cors: props.webOrigin ? [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: [props.webOrigin], exposedHeaders: ['ETag'], maxAge: 3600 }] : undefined,
    });

    // Object Lock must be enabled when the bucket is created; there is deliberately no default retention. Writers set
    // governance retention per object (originals, receipts and audit 11 years, NS records 2 years) only for live
    // documents at the terminal SdI outcome (SEC-10).
    const archive = new s3.Bucket(this, 'FiscalArchive', { ...common, versioned: true, objectLockEnabled: true });
    const breakGlass = new iam.Role(this, 'FiscalArchiveBreakGlass', {
      roleName: breakGlassRoleName(props.stage),
      // Delegation to this account's IAM only: no user, group or role holds sts:AssumeRole on it. The owner grants it
      // for one documented erasure and revokes it afterwards (infra/README.md#storage-buckets).
      assumedBy: new iam.AccountRootPrincipal(),
      maxSessionDuration: Duration.hours(1),
      description: 'Break-glass erasure of governance-locked FiscalArchive objects where the law requires it; nobody may assume it by default (ADR-0021)',
      inlinePolicies: {
        GovernanceErasure: new iam.PolicyDocument({ statements: [
          new iam.PolicyStatement({ actions: ['s3:ListBucket', 's3:ListBucketVersions'], resources: [archive.bucketArn] }),
          new iam.PolicyStatement({ actions: ['s3:GetObjectRetention', 's3:PutObjectRetention', 's3:BypassGovernanceRetention', 's3:DeleteObject', 's3:DeleteObjectVersion'], resources: [archive.arnForObjects('*')] }),
        ] }),
      },
    });
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyGovernanceBypassExceptBreakGlass', effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ['s3:BypassGovernanceRetention'], resources: [archive.arnForObjects('*')],
      conditions: { ArnNotEquals: { 'aws:PrincipalArn': breakGlass.roleArn } },
    }));
    // Compliance mode cannot be shortened or lifted by anyone, which would make a lawful erasure impossible.
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyComplianceMode', effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ['s3:PutObject', 's3:PutObjectRetention'], resources: [archive.arnForObjects('*')],
      conditions: { StringEquals: { 's3:object-lock-mode': 'COMPLIANCE' } },
    }));

    // An export is written once; when it expires it becomes a noncurrent version for one day, so its bytes are gone
    // about 91 days after it was written (S3 runs lifecycle actions asynchronously).
    const backups = new s3.Bucket(this, 'Backups', {
      ...common, versioned: true,
      lifecycleRules: [
        { id: 'expire-exports', expiration: Duration.days(BACKUP_EXPIRY_DAYS), noncurrentVersionExpiration: Duration.days(1), abortIncompleteMultipartUploadAfter: Duration.days(1) },
        { id: 'remove-expired-delete-markers', expiredObjectDeleteMarker: true },
      ],
    });

    // Exported now, with the names CDK gives an automatic cross-stack reference, so the App PRs that use the buckets
    // import them without another Data deploy.
    for (const bucket of [workspace, archive, backups]) {
      this.exportValue(bucket.bucketName);
      this.exportValue(bucket.bucketArn);
    }
    return { workspace, fiscalArchive: archive, backups, breakGlass };
  }
}
