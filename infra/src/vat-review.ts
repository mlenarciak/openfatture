import { CfnOutput, Duration, RemovalPolicy, type Stack, aws_iam as iam, aws_s3 as s3, type aws_lambda as lambda } from 'aws-cdk-lib';
import { GATED_CONTEXT_METADATA } from './protected.js';
import { assertReviewNotice, assertSelfieNotice } from './legal.js';

export function reviewFeature(value: unknown, stage: string, directory?: string): boolean | undefined {
  if (value === undefined) return;
  if (value === false || value === 'false') return false;
  if (value !== true && value !== 'true') throw new Error('reviewUploads must be true or false');
  if (stage === 'prod') assertReviewNotice(directory);
  return true;
}

/** Separate from Workspace, backups and fiscal retention. No download policy or CloudFront distribution.
 * Only the operator's AWS identity may inspect a submission. The API has no object-read permission. */
export function configureReviewInbox(stack: Stack, api: lambda.Function, enabled: boolean | undefined, webOrigin?: string) {
  if (enabled === undefined) return;
  const meta = stack.templateOptions.metadata ?? {};
  stack.templateOptions.metadata = { ...meta, [GATED_CONTEXT_METADATA]: { ...meta[GATED_CONTEXT_METADATA], reviewUploads: enabled } };
  if (!enabled) return;
  if (!webOrigin || !/^https:\/\/[a-z0-9.-]+$/.test(webOrigin)) throw new Error('Private reviews need the canonical hosted web origin and identity pool');
  const bucket = new s3.Bucket(stack, 'VatReviewInbox', {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
    encryption: s3.BucketEncryption.S3_MANAGED, versioned: false, removalPolicy: RemovalPolicy.RETAIN,
    lifecycleRules: [{ id: 'expire-evidence', expiration: Duration.days(1), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    cors: [{ allowedOrigins: [webOrigin], allowedMethods: [s3.HttpMethods.POST], maxAge: 300 }],
  });
  const objects = bucket.arnForObjects('proof/*');
  api.addToRolePolicy(new iam.PolicyStatement({
    actions: ['s3:PutObject'], resources: [objects],
    conditions: { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' } },
  }));
  api.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:DeleteObject'], resources: [objects] }));
  api.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [bucket.bucketArn],
    conditions: { StringLike: { 's3:prefix': 'proof/vfy_*/' }, NumericLessThanEquals: { 's3:max-keys': 4 } } }));
  api.addEnvironment('VAT_REVIEW_BUCKET', bucket.bucketName);
  new CfnOutput(stack, 'VatReviewInboxName', { value: bucket.bucketName });
  return 'https://' + bucket.bucketName + '.s3.' + stack.region + '.amazonaws.com';
}

export function identityVersion(value: unknown, uploads: boolean | undefined, stage: string, directory?: string) {
  if (value === undefined) return;
  if (!uploads || typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value) || !['dev', 'prod'].includes(stage)) {
    throw new Error('reviewIdentityVersion needs reviewUploads and a positive published function version');
  }
  if (stage === 'prod') assertSelfieNotice(directory);
  return value;
}

/** One version only. The API can neither read evidence nor access the provider secret. */
export function configureIdentityCheck(stack: Stack, api: lambda.Function, stage: string, version?: string) {
  if (!version) return;
  if (stack.region !== 'eu-south-1') throw new Error('Identity checks require the Milan region');
  const meta = stack.templateOptions.metadata ?? {};
  stack.templateOptions.metadata = { ...meta, [GATED_CONTEXT_METADATA]: { ...meta[GATED_CONTEXT_METADATA], reviewIdentityVersion: version } };
  const arn = 'arn:aws:lambda:eu-south-1:' + stack.account + ':function:openfatture-' + stage + '-identity-check:' + version;
  api.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [arn] }));
  api.addEnvironment('IDENTITY_CHECK_ARN', arn);
}
