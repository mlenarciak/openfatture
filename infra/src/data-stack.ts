import { DefaultStackSynthesizer, Duration, RemovalPolicy, Stack, type StackProps, aws_cognito as cognito, aws_dynamodb as dynamodb, aws_iam as iam, aws_kms as kms, aws_s3 as s3, aws_sqs as sqs } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { LEDGER_INDEXES, type IndexName } from '../../packages/storage/src/port.js';
import { LEDGER_GSIS } from './ledger-indexes.js';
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
/** The role that alone may bypass governance retention on `FiscalArchive`, assumable only from {@link erasureOperatorRoleName}. */
export const breakGlassRoleName = (stage: Stage) => `openfatture-${stage}-fiscal-archive-break-glass`;
/**
 * The only principal the break-glass trust admits. The role does not exist: the owner creates it for one documented
 * erasure, for one named person, and deletes it afterwards (infra/README.md#break-glass-erasure, ADR-0021).
 */
export const erasureOperatorRoleName = (stage: Stage) => `openfatture-${stage}-erasure-operator`;

/** The CDK properties of a Ledger index: string keys, and its projection exactly as `LEDGER_INDEXES` defines it. */
export function ledgerIndexProps(name: IndexName): dynamodb.GlobalSecondaryIndexProps {
  const index = LEDGER_INDEXES[name];
  return {
    indexName: name,
    partitionKey: { name: index.pk, type: dynamodb.AttributeType.STRING },
    sortKey: { name: index.sk, type: dynamodb.AttributeType.STRING },
    ...(index.projection === 'keys' ? { projectionType: dynamodb.ProjectionType.KEYS_ONLY }
      : index.projection === 'all' ? { projectionType: dynamodb.ProjectionType.ALL }
        : { projectionType: dynamodb.ProjectionType.INCLUDE, nonKeyAttributes: [...index.projection] }),
  };
}

export class DataStack extends Stack {
  readonly table: dynamodb.Table;
  readonly artifacts: s3.Bucket;
  /** Unlocked operational objects with per-prefix expiry (renders, prepared files, test artifacts, imports, exports). */
  readonly workspace: s3.Bucket;
  /** Live fiscal originals, receipts, received invoices, NS records and audit JSONL; Object Lock without default retention. */
  readonly fiscalArchive: s3.Bucket;
  /** Weekly DynamoDB table exports, expiring after 90 days. */
  readonly backups: s3.Bucket;
  /** The only principal allowed `s3:BypassGovernanceRetention` and legal holds on `FiscalArchive`; its trust admits only the erasure-operator role. */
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
      // PR-14, in place on the retained table (no key or index change): the `ttl` attribute (epoch seconds) expires
      // idempotency records, events, deliveries and invitations; the stream feeds the PR-21 router, which needs only
      // new images (ARCH-04), so no old image of customer data ever leaves the table.
      timeToLiveAttribute: 'ttl',
      stream: dynamodb.StreamViewType.NEW_IMAGE,
    });
    // Exported now, under the name an automatic cross-stack reference uses, so the PR-21 router (App) needs no Data deploy.
    this.exportValue(this.table.tableStreamArn!);
    // One index per deploy, each deployed alone and ACTIVE before the next Data deploy (ledger-indexes.ts).
    for (const name of LEDGER_GSIS) this.table.addGlobalSecondaryIndex(ledgerIndexProps(name));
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
    // The legacy pool stays retained, empty and exported until OPS-B (plan §4.7, ADR-0004): explicit, so the export
    // survives the day App stops importing it (PR-19, PR-57). The name is the one App imports today.
    this.exportValue(this.userPool.userPoolId);
  }

  /**
   * `dynamodb:Query` on the named Ledger indexes, and on nothing else. CDK's own table grants cover every index of the
   * table (`<table>/index/*`) once it has one, so a role would gain each later index (GSI2's global work queues for
   * the API, say) without a line of its code changing: grant indexes by name instead.
   */
  grantIndexQuery(grantee: iam.IGrantable, indexes: readonly IndexName[]): iam.Grant {
    if (!indexes.length || indexes.some(name => !LEDGER_GSIS.includes(name))) throw new Error(`grantIndexQuery: ${indexes.join(', ') || 'no index'} is not a Ledger index (${LEDGER_GSIS.join(', ')})`);
    return iam.Grant.addToPrincipal({ grantee, actions: ['dynamodb:Query'], resourceArns: indexes.map(name => `${this.table.tableArn}/index/${name}`) });
  }

  /**
   * What a reader of GSI2's global work queues needs (ADR-0006, PR-26): `dynamodb:Query` on `gsi2`, which returns
   * item keys only; `dynamodb:GetItem` on the table to read each item (any item: queue items carry no attribute an IAM
   * condition could scope the read to); and `kms:Decrypt` on the DataKey through DynamoDB only (`kms:ViaService`).
   * Never for a tenant-facing role: the queues span every tenant. Writes are granted separately. The DataKey grant
   * makes the grantee's deploy the owner's (preflight `protected-data-grant`).
   */
  grantWorkQueueRead(grantee: iam.IGrantable): iam.Grant {
    return this.grantIndexQuery(grantee, ['gsi2'])
      .combine(iam.Grant.addToPrincipal({ grantee, actions: ['dynamodb:GetItem'], resourceArns: [this.table.tableArn] }))
      .combine(iam.Grant.addToPrincipal({ grantee, actions: ['kms:Decrypt'], resourceArns: [this.encryptionKey.keyArn], conditions: { StringEquals: { 'kms:ViaService': `dynamodb.${this.region}.amazonaws.com` } } }));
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

    const workspace = new s3.Bucket(this, 'Workspace', {
      ...common, versioned: false,
      lifecycleRules: [
        ...Object.entries(WORKSPACE_EXPIRY_DAYS).map(([prefix, days]): s3.LifecycleRule => ({ id: `expire-${prefix.slice(0, -1)}`, prefix, expiration: Duration.days(days) })),
        { id: 'abort-incomplete-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      // Browser uploads are presigned POSTs (the policy carries content-length-range, PR-42): no other method or origin.
      cors: props.webOrigin ? [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: [props.webOrigin], exposedHeaders: ['ETag'], maxAge: 3600 }] : undefined,
    });

    // Object Lock must be enabled when the bucket is created; there is deliberately no default retention (SEC-10).
    // Writers set governance retention per object: live fiscal originals and receipts (copied at the terminal SdI
    // outcome), received invoices and audit JSONL for 11 years, NS records for 2 years.
    const archive = new s3.Bucket(this, 'FiscalArchive', { ...common, versioned: true, objectLockEnabled: true });
    const breakGlass = new iam.Role(this, 'FiscalArchiveBreakGlass', {
      roleName: breakGlassRoleName(props.stage),
      // A trust on the account alone would let every principal with sts:AssumeRole on `*` (any administrator of this
      // shared account) assume the role. The condition admits only the erasure-operator role, which does not exist
      // until the owner creates it for one case, and session names `erasure-<case>`: reaching the role takes an IAM
      // write that CloudTrail records (infra/README.md#break-glass-erasure).
      assumedBy: new iam.AccountRootPrincipal().withConditions({
        ArnEquals: { 'aws:PrincipalArn': `arn:${this.partition}:iam::${this.account}:role/${erasureOperatorRoleName(props.stage)}` },
        StringLike: { 'sts:RoleSessionName': 'erasure-*' },
      }),
      maxSessionDuration: Duration.hours(1),
      description: `Break-glass erasure of governance-locked FiscalArchive objects where the law requires it; assumable only from the ${erasureOperatorRoleName(props.stage)} role, which the owner creates for one documented erasure (ADR-0021)`,
      inlinePolicies: {
        GovernanceErasure: new iam.PolicyDocument({ statements: [
          new iam.PolicyStatement({ actions: ['s3:ListBucket', 's3:ListBucketVersions'], resources: [archive.bucketArn] }),
          new iam.PolicyStatement({
            actions: ['s3:GetObjectRetention', 's3:PutObjectRetention', 's3:GetObjectLegalHold', 's3:PutObjectLegalHold', 's3:BypassGovernanceRetention', 's3:DeleteObject', 's3:DeleteObjectVersion'],
            resources: [archive.arnForObjects('*')],
          }),
        ] }),
      },
    });
    const objects = archive.arnForObjects('*');
    const everyone = [new iam.AnyPrincipal()];
    // Only the break-glass role may lift a governance lock or touch a legal hold: a hold survives the bypass, so a hold
    // set by any writer would defeat a lawful erasure (plan §5.6).
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyBypassAndLegalHoldExceptBreakGlass', effect: iam.Effect.DENY, principals: everyone,
      actions: ['s3:BypassGovernanceRetention', 's3:PutObjectLegalHold'], resources: [objects],
      conditions: { ArnNotEquals: { 'aws:PrincipalArn': breakGlass.roleArn } },
    }));
    // An allowlist: a request that names a lock mode must name GOVERNANCE. Compliance mode cannot be shortened or
    // lifted by anyone, not even the root user, so it would make a lawful erasure impossible.
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyLockModesOtherThanGovernance', effect: iam.Effect.DENY, principals: everyone,
      actions: ['s3:PutObject', 's3:PutObjectRetention'], resources: [objects],
      conditions: { Null: { 's3:object-lock-mode': 'false' }, StringNotEquals: { 's3:object-lock-mode': 'GOVERNANCE' } },
    }));
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyLegalHoldOnUpload', effect: iam.Effect.DENY, principals: everyone,
      actions: ['s3:PutObject'], resources: [objects],
      conditions: { StringEqualsIgnoreCase: { 's3:object-lock-legal-hold': 'ON' } },
    }));
    // The request keys above do not cover what S3 applies from a bucket default rule, nor the lock a replica keeps
    // from its source: the bucket never gets a default rule, and nothing replicates into it. Only CloudFormation's
    // execution role keeps PutBucketObjectLockConfiguration, so that an update of the bucket cannot fail on it; the
    // deploy preflight blocks any ObjectLockConfiguration on a protected bucket.
    const cfnExecutionRole = `arn:${this.partition}:iam::${this.account}:role/cdk-${DefaultStackSynthesizer.DEFAULT_QUALIFIER}-cfn-exec-role-${this.account}-${this.region}`;
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyDefaultRetention', effect: iam.Effect.DENY, principals: everyone,
      actions: ['s3:PutBucketObjectLockConfiguration'], resources: [archive.bucketArn],
      conditions: { ArnNotEquals: { 'aws:PrincipalArn': cfnExecutionRole } },
    }));
    archive.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyReplicationInto', effect: iam.Effect.DENY, principals: everyone,
      actions: ['s3:ReplicateObject', 's3:ReplicateDelete', 's3:ReplicateTags'], resources: [objects],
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
