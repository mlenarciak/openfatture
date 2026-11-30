import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, aws_cloudwatch as cloudwatch, aws_iam as iam, aws_route53 as route53, aws_ses as ses, aws_sns as sns } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { notify } from './operations.js';
import {
  alarmsTopicName, BOUNCE_RATE_THRESHOLD, COMPLAINT_RATE_THRESHOLD, configurationSetName, dmarcRecord, DOMAIN_SPF, MAIL_FROM_SPF, mailFromMx, type MailConfig,
} from './mail-config.js';

interface IdentityStackProps extends StackProps {
  stage: 'dev' | 'prod';
  mail: MailConfig;
}

/**
 * `Openfatture-<stage>-Identity` (plan §4.1, §4.7, ADR-0004), v0: the verified sending identity, deployed at least
 * one deploy before the user pool that sends through it (ARCH-01, PR-15). It references no other stack. Construct
 * IDs are deployed state: `SesIdentity` is protected (infra/src/protected.ts) and never renamed.
 */
export class IdentityStack extends Stack {
  readonly emailIdentity: ses.EmailIdentity;
  readonly configurationSet: ses.ConfigurationSet;
  readonly feedbackTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: IdentityStackProps) {
    super(scope, id, props);
    const { stage, mail } = props;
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

    new CfnOutput(this, 'MailIdentity', { value: this.emailIdentity.emailIdentityName });
    new CfnOutput(this, 'MailFromDomain', { value: mail.mailFromDomain });
    new CfnOutput(this, 'MailConfigurationSetName', { value: this.configurationSet.configurationSetName });
    new CfnOutput(this, 'MailFeedbackTopicArn', { value: this.feedbackTopic.topicArn });
  }
}
