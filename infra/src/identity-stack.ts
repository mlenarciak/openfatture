import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, aws_cloudwatch as cloudwatch, aws_cognito as cognito, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_route53 as route53, aws_ses as ses, aws_sns as sns } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { DataStack } from './data-stack.js';
import type { IdentityConfig } from './identity-config.js';
import { assertLegalReady } from './legal.js';
import { assertStackPrefix } from './log-groups.js';
import { LOGIN_BRANDING_SETTINGS, loginBrandingAssets } from './login-branding.js';
import { notify, RESERVED_CONCURRENCY } from './operations.js';
import { GATED_CONTEXT_METADATA } from './protected.js';
import {
  alarmsTopicName, BOUNCE_RATE_THRESHOLD, COMPLAINT_RATE_THRESHOLD, configurationSetName, dmarcRecord, DOMAIN_SPF, MAIL_FROM_SPF, mailFromMx, type MailConfig,
} from './mail-config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

interface IdentityStackProps extends StackProps {
  stage: 'dev' | 'prod';
  mail: MailConfig;
  /** The Ledger, where the invite codes live, and the DataKey that encrypts it and the trigger log groups. */
  data: DataStack;
  /** The web app's canonical origin (`https://<domainName>`): the only callback and sign-out target of WebClientV2. */
  webOrigin: string;
  identity: IdentityConfig;
  /** Unit tests supply inline code; deployments bundle apps/api/src/identity/*.ts. */
  triggerCode?: lambda.Code;
  /** Tests only: the legal pages that an open sign-up gate requires (default legal/). */
  legalDirectory?: string;
}

/**
 * `Openfatture-<stage>-Identity` (plan §4.1, §4.7, ADR-0004). PR-07 created the verified sending identity; PR-15 adds
 * the user pool `UsersV2` that sends through it, its triggers, app client, managed login and `operators` group. It
 * references only Data (the Ledger and the DataKey); App references it. Construct IDs are deployed state: `SesIdentity`
 * and `UsersV2` are protected (infra/src/protected.ts) and never renamed.
 */
export class IdentityStack extends Stack {
  readonly emailIdentity: ses.EmailIdentity;
  readonly configurationSet: ses.ConfigurationSet;
  readonly feedbackTopic: sns.Topic;
  /** Absent only while a fresh environment's first Identity deploy waits for SES (`identityPool=false`). */
  readonly usersV2?: cognito.UserPool;
  readonly webClientV2?: cognito.UserPoolClient;
  readonly loginV2?: cognito.UserPoolDomain;

  constructor(scope: Construct, id: string, props: IdentityStackProps) {
    super(scope, id, props);
    const { stage, mail } = props;
    // The trigger log groups use the DataKey, which admits only generated names under this stage's prefix (ADR-0027).
    assertStackPrefix(this.stackName, stage, 'IdentityStack');
    if (props.data.stage !== stage) throw new Error(`IdentityStack ${this.stackName} (stage ${stage}) cannot use the ${props.data.stage} Data stack`);
    // No public sign-up on draft legal pages or without a named controller (ADR-0019, PR-24): the build fails instead.
    if (props.identity.signupGate === 'open') assertLegalReady(props.legalDirectory);
    const zone = route53.HostedZone.fromHostedZoneId(this, 'MailHostedZone', mail.hostedZoneId);
    const fqdn = (name: string) => `${name}.`;

    // Dedicated configuration set (ROAD-05): OpenFatture's reputation is measured apart from the account's other senders.
    this.configurationSet = new ses.ConfigurationSet(this, 'MailConfigurationSet', {
      configurationSetName: configurationSetName(stage),
      reputationMetrics: true,
      sendingEnabled: true,
      suppressionReasons: ses.SuppressionReasons.BOUNCES_AND_COMPLAINTS,
    });
    // Bounce and complaint events for the consumers PR-38 adds; the event destination grants SES publish rights
    // scoped to this account and configuration set.
    this.feedbackTopic = new sns.Topic(this, 'MailFeedback', { topicName: `openfatture-${stage}-mail-feedback`, displayName: 'OpenFatture mail bounces and complaints' });
    this.configurationSet.addEventDestination('BounceComplaint', {
      destination: ses.EventDestination.snsTopic(this.feedbackTopic),
      events: [ses.EmailSendingEvent.BOUNCE, ses.EmailSendingEvent.COMPLAINT],
    });
    // The events carry recipient addresses: no principal of this shared account subscribes until PR-38 replaces this
    // statement with its own consumer (and KMS encryption).
    this.feedbackTopic.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'NoSubscriberUntilPr38', effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()], actions: ['sns:Subscribe'], resources: [this.feedbackTopic.topicArn],
    }));

    this.emailIdentity = new ses.EmailIdentity(this, 'SesIdentity', {
      identity: ses.Identity.domain(mail.domain),
      configurationSet: this.configurationSet,
      dkimSigning: true,
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
      mailFromDomain: mail.mailFromDomain,
      // Without the MX, SES falls back to amazonses.com: SPF alignment is lost but DKIM still aligns, so DMARC passes.
      mailFromBehaviorOnMxFailure: ses.MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE,
      // Forwarded feedback would go to no-reply@<domain>, which has no mailbox; the event destination tracks it instead.
      feedbackForwarding: false,
    });
    // DeletionPolicy RetainExceptOnCreate, UpdateReplacePolicy Retain: once created the identity is never deleted, but
    // a failed first create rolls it back with its records instead of orphaning it (a retry would hit AlreadyExists).
    this.emailIdentity.applyRemovalPolicy(RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE);

    // Easy DKIM: three CNAMEs to SES-managed 2048-bit keys, which SES rotates.
    this.emailIdentity.dkimRecords.forEach((record, index) => new route53.CfnRecordSet(this, `DkimRecord${index + 1}`, {
      hostedZoneId: mail.hostedZoneId, name: record.name, type: 'CNAME', resourceRecords: [record.value], ttl: '1800',
    }));
    new route53.MxRecord(this, 'MailFromMx', { zone, recordName: fqdn(mail.mailFromDomain), values: [{ priority: 10, hostName: mailFromMx(this.region) }] });
    new route53.TxtRecord(this, 'MailFromSpf', { zone, recordName: fqdn(mail.mailFromDomain), values: [MAIL_FROM_SPF] });
    new route53.TxtRecord(this, 'DomainSpf', { zone, recordName: fqdn(mail.domain), values: [DOMAIN_SPF] });
    new route53.TxtRecord(this, 'Dmarc', { zone, recordName: fqdn(`_dmarc.${mail.domain}`), values: [dmarcRecord(mail)] });
    if (mail.caa) {
      new route53.CaaRecord(this, 'Caa', { zone, recordName: fqdn(mail.domain), values: [{ flag: 0, tag: route53.CaaTag.ISSUE, value: 'amazon.com' }] });
      Annotations.of(this).addInfo(`[U] dnsCaa=true lets only Amazon (ACM) issue public certificates for ${mail.domain}. Its effect on the AdE-issued SdI certificate is unverified (R:aws-live-state R13); see infra/README.md#mail-identity.`);
    }

    // Reputation alarms on the configuration set's own metrics, to the fixed-name alarms topic of the App stack (PR-04).
    // A name, not a reference: Identity never depends on App. CloudWatch does not validate the action, so the alarms
    // deploy before the topic exists and notify once it does. Like every PR-04 alarm, they notify when they fire and
    // when they recover, and the description says what happened and where to look in Italian and English.
    const alarms = sns.Topic.fromTopicArn(this, 'AlarmsTopic', this.formatArn({ service: 'sns', resource: alarmsTopicName(stage) }));
    const set = configurationSetName(stage);
    const runbook = { it: 'leggi infra/README.md#mail-identity (Quando scatta un allarme di reputazione) e controlla gli indirizzi soppressi', en: 'read infra/README.md#mail-identity (When a reputation alarm fires) and check the suppressed addresses' };
    const reputationAlarm = (id: string, metricName: string, threshold: number, it: string, en: string) => notify(alarms, new cloudwatch.Alarm(this, id, {
      alarmDescription: `IT: posta OpenFatture (configuration set ${set}), ${it}; ${runbook.it}. EN: OpenFatture mail (configuration set ${set}), ${en}; ${runbook.en}.`,
      metric: new cloudwatch.Metric({ namespace: 'AWS/SES', metricName, dimensionsMap: { 'ses:configuration-set': set }, statistic: 'Average', period: Duration.hours(1) }),
      threshold, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD, evaluationPeriods: 1,
      // SES publishes reputation rates only while mail is sent: no data keeps the last state (AWS guidance).
      treatMissingData: cloudwatch.TreatMissingData.IGNORE,
    }));
    reputationAlarm('MailBounceRate', 'Reputation.BounceRate', BOUNCE_RATE_THRESHOLD, 'tasso di mancato recapito oltre il 2%', 'bounce rate above 2%');
    reputationAlarm('MailComplaintRate', 'Reputation.ComplaintRate', COMPLAINT_RATE_THRESHOLD, 'tasso di segnalazioni di spam oltre lo 0,05%', 'complaint rate above 0.05%');

    // The sign-up gate is owner-gated context (plan §8.0, ADR-0019): the preflight compares this record with the deployed one.
    this.templateOptions.metadata = { ...this.templateOptions.metadata, [GATED_CONTEXT_METADATA]: { signupGate: props.identity.signupGate } };
    if (props.identity.pool) {
      const pool = this.createUsersV2(props);
      ({ usersV2: this.usersV2, webClientV2: this.webClientV2, loginV2: this.loginV2 } = pool);
      new CfnOutput(this, 'UserPoolV2Id', { value: pool.usersV2.userPoolId });
      new CfnOutput(this, 'WebClientV2Id', { value: pool.webClientV2.userPoolClientId });
      new CfnOutput(this, 'LoginV2Url', { value: pool.loginV2.baseUrl() });
    }

    new CfnOutput(this, 'MailIdentity', { value: this.emailIdentity.emailIdentityName });
    new CfnOutput(this, 'MailFromDomain', { value: mail.mailFromDomain });
    new CfnOutput(this, 'MailConfigurationSetName', { value: this.configurationSet.configurationSetName });
    new CfnOutput(this, 'MailFeedbackTopicArn', { value: this.feedbackTopic.topicArn });
  }

  /**
   * `UsersV2` (plan §4.7, ADR-0004, ADR-0019): case-insensitive email usernames, `email` required and re-verified before
   * a change, deletion protection, Essentials with choice-based sign-in (password or email OTP), a 12-character
   * password without composition rules (SEC-08), optional TOTP, SES `DEVELOPER` email from `no-reply@<mail domain>`
   * through the dedicated configuration set, and self sign-up behind the pre-sign-up invite gate. Retained: once users
   * exist it is never deleted with the stack, and a rolled-back first create leaves an empty pool to delete by hand.
   */
  private createUsersV2(props: IdentityStackProps) {
    const { stage, mail, data, identity } = props;
    const preSignUp = this.trigger(props, 'PreSignUp', 'pre-sign-up', RESERVED_CONCURRENCY.preSignUp, { TABLE_NAME: data.table.tableName, SIGNUP_GATE: identity.signupGate },
      'OpenFatture UsersV2 pre-sign-up: invite code, disposable domains, activation links (ADR-0019)');
    // One use of an invite code, and nothing else: UpdateItem on INVCODE# items, through DynamoDB only.
    preSignUp.addToRolePolicy(new iam.PolicyStatement({
      actions: ['dynamodb:UpdateItem'], resources: [data.table.tableArn],
      conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['INVCODE#*'] } },
    }));
    // The acceptance of the legal texts at sign-up (PR-24). IAM confines the role to CONSENT# partitions, which hold
    // nothing else, so it can never write a USER# membership or an invite code, and it cannot read an old item back
    // (ReturnValues). The code itself writes conditionally (attribute_not_exists), keeping the first acceptance.
    preSignUp.addToRolePolicy(new iam.PolicyStatement({
      actions: ['dynamodb:PutItem'], resources: [data.table.tableArn],
      conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['CONSENT#*'] }, StringEqualsIfExists: { 'dynamodb:ReturnValues': 'NONE' } },
    }));
    preSignUp.addToRolePolicy(new iam.PolicyStatement({
      actions: ['kms:Decrypt', 'kms:DescribeKey', 'kms:Encrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*'], resources: [data.encryptionKey.keyArn],
      conditions: { StringEquals: { 'kms:ViaService': `dynamodb.${this.region}.amazonaws.com` } },
    }));
    const customMessage = this.trigger(props, 'CustomMessage', 'custom-message', RESERVED_CONCURRENCY.customMessage, {},
      'OpenFatture UsersV2 custom message: IT/EN emails by locale');

    const users = new cognito.UserPool(this, 'UsersV2', {
      userPoolName: `openfatture-${stage}-users-v2`,
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: true,
      signInAliases: { email: true }, signInCaseSensitive: false,
      standardAttributes: { email: { required: true, mutable: true } },
      autoVerify: { email: true }, keepOriginal: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      signInPolicy: { allowedFirstAuthFactors: { password: true, emailOtp: true } },
      passwordPolicy: { minLength: 12, requireLowercase: false, requireUppercase: false, requireDigits: false, requireSymbols: false, tempPasswordValidity: Duration.days(3) },
      mfa: cognito.Mfa.OPTIONAL, mfaSecondFactor: { otp: true, sms: false },
      email: cognito.UserPoolEmail.withSES({
        fromEmail: `no-reply@${mail.domain}`, fromName: 'OpenFatture', sesRegion: this.region, sesVerifiedDomain: mail.domain,
        configurationSetName: this.configurationSet.configurationSetName,
      }),
      // The custom-message trigger replaces these; they are the fallback text Cognito validates.
      userVerification: { emailStyle: cognito.VerificationEmailStyle.CODE, emailSubject: 'OpenFatture: codice di verifica / verification code', emailBody: 'Codice di verifica / Verification code: {####}' },
      userInvitation: { emailSubject: 'OpenFatture: il tuo account / your account', emailBody: 'Utente / User: {username}. Password temporanea / Temporary password: {####}' },
      lambdaTriggers: { preSignUp, customMessage },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Cognito sends only through an identity SES has verified; the deploy gate checks it (ARCH-01).
    users.node.addDependency(this.emailIdentity);
    // Operators (SEC-08): membership is an AWS administrator's act; no API or role here grants it. Mandatory TOTP is
    // enforced by the operator console (PR-34): the pool's MFA stays optional for everyone else.
    new cognito.UserPoolGroup(this, 'OperatorsGroup', { userPool: users, groupName: 'operators', description: 'OpenFatture operators: verification queue and operator console. Managed by AWS administrators only; the console refuses members without TOTP (PR-34).' });
    const login = new cognito.UserPoolDomain(this, 'LoginV2', { userPool: users, cognitoDomain: { domainPrefix: identity.domainPrefix }, managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN });
    const client = new cognito.UserPoolClient(this, 'WebClientV2', {
      userPool: users, userPoolClientName: `openfatture-${stage}-web-v2`,
      generateSecret: false, preventUserExistenceErrors: true, enableTokenRevocation: true,
      // Choice-based sign-in only. Rotation (the grace period) keeps CDK from adding ALLOW_REFRESH_TOKEN_AUTH, which
      // conflicts with it: refresh goes through /oauth2/token (PR-19).
      authFlows: { user: true },
      refreshTokenRotationGracePeriod: Duration.seconds(10),
      accessTokenValidity: Duration.minutes(15), idTokenValidity: Duration.minutes(15), refreshTokenValidity: Duration.days(30),
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      oAuth: {
        flows: { authorizationCodeGrant: true }, scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${props.webOrigin}/auth/callback`], logoutUrls: [`${props.webOrigin}/`],
      },
      readAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true, emailVerified: true, fullname: true, locale: true, timezone: true }),
      // A client must be able to write every required attribute (email); a new address takes effect only once verified.
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true, fullname: true, locale: true, timezone: true }),
    });
    new cognito.CfnManagedLoginBranding(this, 'LoginV2Branding', {
      userPoolId: users.userPoolId, clientId: client.userPoolClientId, settings: LOGIN_BRANDING_SETTINGS, assets: loginBrandingAssets(),
    });
    return { usersV2: users, webClientV2: client, loginV2: login };
  }

  /** A trigger function: 5 s (Cognito's own limit), reserved concurrency, a DataKey-encrypted log group. */
  private trigger(props: IdentityStackProps, id: string, entry: string, reserved: number, environment: Record<string, string>, description: string): lambda.Function {
    const logGroup = new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: props.data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    const common = {
      description, runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64,
      memorySize: 256, timeout: Duration.seconds(5), logGroup, reservedConcurrentExecutions: reserved, environment,
    };
    return props.triggerCode
      ? new lambda.Function(this, id, { ...common, handler: 'index.handler', code: props.triggerCode })
      : new nodejs.NodejsFunction(this, id, {
          ...common, entry: path.join(root, `apps/api/src/identity/${entry}.ts`), handler: 'handler',
          depsLockFilePath: path.join(root, 'package-lock.json'), projectRoot: root,
          bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: [], format: nodejs.OutputFormat.CJS },
        });
  }
}
