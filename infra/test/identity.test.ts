import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { buildOpenfattureApp } from '../src/build-app.js';
import { alarmsTopicName, deploymentMail } from '../src/mail-config.js';
import { stackDependencies } from '../src/stack-graph.js';
import { approvalClass, runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';

const IDENTITY = 'Openfatture-prod-Identity';
const { assembly, templates, profile } = synthProfile();
// Account-portable (ADR-0001): the account and zone come from the profile, never from the test.
const ACCOUNT = profile.account, ZONE = profile.context.hostedZoneId;
const identity = Template.fromJSON(templates[IDENTITY] as Record<string, unknown>);
const record = (name: string, type: string) => Object.values(identity.findResources('AWS::Route53::RecordSet', { Properties: { Name: name, Type: type } }));

test('the Identity stack verifies openfatture.com in SES with Easy DKIM, MAIL FROM and the dedicated configuration set, and retains it', () => {
  identity.resourceCountIs('AWS::SES::EmailIdentity', 1);
  identity.hasResource('AWS::SES::EmailIdentity', {
    DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
    Properties: {
      EmailIdentity: 'openfatture.com',
      DkimAttributes: { SigningEnabled: true }, DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' },
      MailFromAttributes: { MailFromDomain: 'mail.openfatture.com', BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' },
      FeedbackAttributes: { EmailForwardingEnabled: false },
      ConfigurationSetAttributes: { ConfigurationSetName: { Ref: Match.stringLikeRegexp('^MailConfigurationSet') } },
    },
  });
  assert.equal(assembly.getStackByName(IDENTITY).terminationProtection, true);
  assert.ok(Object.keys(identity.findResources('AWS::SES::EmailIdentity')).includes('SesIdentity3ED17C37'), 'the logical ID pinned in infra/src/protected.ts');
});

test('Route 53 gets the three DKIM CNAMEs, the MAIL FROM MX and SPF, apex SPF -all and DMARC p=reject, and no CAA by default', () => {
  const dkim = Object.values(identity.findResources('AWS::Route53::RecordSet', { Properties: { Type: 'CNAME' } }));
  assert.deepEqual(dkim.map(resource => resource.Properties.Name['Fn::GetAtt'][1]), ['DkimDNSTokenName1', 'DkimDNSTokenName2', 'DkimDNSTokenName3']);
  assert.deepEqual(dkim.map(resource => resource.Properties.ResourceRecords[0]['Fn::GetAtt'][1]), ['DkimDNSTokenValue1', 'DkimDNSTokenValue2', 'DkimDNSTokenValue3']);
  assert.deepEqual(record('mail.openfatture.com.', 'MX')[0].Properties.ResourceRecords, ['10 feedback-smtp.eu-south-1.amazonses.com']);
  assert.deepEqual(record('mail.openfatture.com.', 'TXT')[0].Properties.ResourceRecords, ['"v=spf1 include:amazonses.com -all"']);
  assert.deepEqual(record('openfatture.com.', 'TXT')[0].Properties.ResourceRecords, ['"v=spf1 -all"']);
  assert.deepEqual(record('_dmarc.openfatture.com.', 'TXT')[0].Properties.ResourceRecords, ['"v=DMARC1; p=reject"'], 'no rua until the report mailbox exists');
  const records = Object.values(identity.findResources('AWS::Route53::RecordSet'));
  assert.equal(records.length, 7);
  assert.ok(records.every(resource => resource.Properties.HostedZoneId === ZONE), 'every record goes to the openfatture.com zone');
  assert.ok(!records.some(resource => ['A', 'AAAA'].includes(resource.Properties.Type)), 'the web and SdI aliases stay where they are');
});

test('the configuration set publishes reputation metrics, suppresses bounces and complaints, and sends both events to SNS', () => {
  identity.hasResourceProperties('AWS::SES::ConfigurationSet', {
    Name: 'openfatture-prod', ReputationOptions: { ReputationMetricsEnabled: true }, SendingOptions: { SendingEnabled: true },
    SuppressionOptions: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
  });
  identity.hasResourceProperties('AWS::SES::ConfigurationSetEventDestination', {
    EventDestination: { Enabled: true, MatchingEventTypes: ['bounce', 'complaint'], SnsDestination: { TopicARN: { Ref: Match.stringLikeRegexp('^MailFeedback') } } },
  });
  identity.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'openfatture-prod-mail-feedback' });
  // SES may publish only for this account and configuration set (confused-deputy guard).
  identity.hasResourceProperties('AWS::SNS::TopicPolicy', { PolicyDocument: { Statement: [Match.objectLike({
    Action: 'sns:Publish', Effect: 'Allow', Principal: { Service: 'ses.amazonaws.com' },
    Condition: { StringEquals: { 'AWS:SourceAccount': ACCOUNT, 'AWS:SourceArn': Match.anyValue() } },
  })] } });
});

test('reputation alarms fire above 2% bounces and 0.05% complaints of the configuration set and notify the fixed-name alarms topic', () => {
  const alarms = Object.values(identity.findResources('AWS::CloudWatch::Alarm')).map(resource => resource.Properties);
  assert.deepEqual(alarms.map(alarm => [alarm.MetricName, alarm.Threshold, alarm.ComparisonOperator]), [
    ['Reputation.BounceRate', 0.02, 'GreaterThanThreshold'],
    ['Reputation.ComplaintRate', 0.0005, 'GreaterThanThreshold'],
  ]);
  for (const alarm of alarms) {
    assert.equal(alarm.Namespace, 'AWS/SES');
    assert.deepEqual(alarm.Dimensions, [{ Name: 'ses:configuration-set', Value: 'openfatture-prod' }], 'the dedicated set, not the shared account-level rate');
    assert.equal(alarm.TreatMissingData, 'ignore');
    assert.deepEqual(alarm.AlarmActions, [{ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:sns:eu-south-1:${ACCOUNT}:openfatture-prod-alarms`]] }]);
    assert.match(alarm.AlarmDescription, /OpenFatture mail .* \/ Posta OpenFatture: /, 'English and Italian');
  }
  // Contract with PR-04: when the App stack defines the alarms topic, it uses the same fixed name.
  const appTopics = Object.values((templates['Openfatture-prod-App'] as CfnTemplate).Resources ?? {}).filter(resource => resource.Type === 'AWS::SNS::Topic' && /-alarms$/.test(String(resource.Properties?.TopicName)));
  for (const topic of appTopics) assert.equal(topic.Properties!.TopicName, alarmsTopicName('prod'));
});

test('Identity references no other stack, and its first deploy is owner-gated with no change to Data, App or SdiTest', () => {
  const graph = stackDependencies(assembly.manifest, templates);
  assert.deepEqual([...graph.get(IDENTITY)!], [], 'no reference into App (or Data, until PR-15)');
  for (const [name, deps] of graph) assert.ok(!deps.has(IDENTITY), `${name} does not depend on the mail identity`);
  assert.ok(!JSON.stringify(templates[IDENTITY]).includes('Fn::ImportValue'));
  const stacks = Object.entries(templates).map(([name, template]) => ({ name, before: name === IDENTITY ? null : template as CfnTemplate, after: template as CfnTemplate }));
  const report = runPreflight({ stacks, domainName: 'openfatture.com' });
  assert.deepEqual(report.changedStacks, [IDENTITY]);
  assert.deepEqual([...new Set(report.findings.map(finding => `${finding.severity} ${finding.rule}`))].sort(), ['owner dns', 'owner identity-stack']);
  assert.deepEqual(report.gates, [], 'no user pool yet, so no SES gate');
  assert.equal(approvalClass(report), 'owner');
});

/** A dev-stage app with the custom domain trio (the prod stage is synthesized only from the profile). */
function devApp(context: Record<string, string>) {
  const webDirectory = mkdtempSync(path.join(os.tmpdir(), 'openfatture-mail-web-'));
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-mail-synth-')), context: {
    stage: 'dev', domainName: 'fatture.example.it', hostedZoneId: 'Z1234567890', certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc', ...context,
  } });
  const stacks = buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { webDirectory, apiCode: lambda.Code.fromInline('exports.handler=async()=>({})') });
  return { stacks, templates: Object.fromEntries(app.synth().stacks.map(stack => [stack.stackName, stack.template])) };
}

test('the mail identity is opt-in: without mailDomain there is no Identity stack, and with it Data and App are unchanged', () => {
  const without = devApp({});
  assert.equal(without.stacks.identity, undefined);
  assert.deepEqual(Object.keys(without.templates).sort(), ['Openfatture-dev-App', 'Openfatture-dev-Data']);
  const withMail = devApp({ mailDomain: 'fatture.example.it', dmarcReportMailbox: 'dmarc', dnsCaa: 'true' });
  for (const name of ['Openfatture-dev-Data', 'Openfatture-dev-App']) assert.deepEqual(withMail.templates[name], without.templates[name], `${name} is unchanged`);
  const dev = Template.fromJSON(withMail.templates['Openfatture-dev-Identity'] as Record<string, unknown>);
  dev.hasResourceProperties('AWS::Route53::RecordSet', { Name: '_dmarc.fatture.example.it.', ResourceRecords: ['"v=DMARC1; p=reject; rua=mailto:dmarc@fatture.example.it"'] });
  dev.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'fatture.example.it.', Type: 'CAA', ResourceRecords: ['0 issue "amazon.com"'] });
  dev.hasResourceProperties('AWS::SES::ConfigurationSet', { Name: 'openfatture-dev' });
  assert.equal(withMail.stacks.identity!.terminationProtection, false);
  Annotations.fromStack(withMail.stacks.identity!).hasInfo('*', Match.stringLikeRegexp('^\\[U\\] dnsCaa=true'));
});

test('mail context is validated: a domain inside the custom domain zone, a bare mailbox local part, strict booleans', () => {
  const trio = { domainName: 'openfatture.com', hostedZoneId: ZONE, certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc' };
  const parse = (context: Record<string, unknown>) => deploymentMail(key => context[key]);
  assert.equal(parse(trio), undefined);
  assert.deepEqual(parse({ ...trio, mailDomain: 'OpenFatture.com' }), { domain: 'openfatture.com', mailFromDomain: 'mail.openfatture.com', hostedZoneId: ZONE, caa: false });
  assert.deepEqual(parse({ ...trio, mailDomain: 'app.openfatture.com', dmarcReportMailbox: 'dmarc-reports', dnsCaa: true }), { domain: 'app.openfatture.com', mailFromDomain: 'mail.app.openfatture.com', hostedZoneId: ZONE, dmarcReportMailbox: 'dmarc-reports', caa: true });
  assert.throws(() => parse({ mailDomain: 'openfatture.com' }), /requires the custom domain context/);
  assert.throws(() => parse({ ...trio, mailDomain: 'example.com' }), /must be openfatture.com or one of its subdomains/);
  assert.throws(() => parse({ ...trio, mailDomain: 'notopenfatture.com' }), /one of its subdomains/);
  for (const mailDomain of ['https://openfatture.com', 'openfatture.com.', '*.openfatture.com', '']) assert.throws(() => parse({ ...trio, mailDomain }), /fully qualified DNS name/);
  for (const dmarcReportMailbox of ['dmarc@openfatture.com', 'a;p=none', 'x,mailto:y', 'Dmarc', '']) assert.throws(() => parse({ ...trio, mailDomain: 'openfatture.com', dmarcReportMailbox }), /local part only/);
  assert.throws(() => parse({ ...trio, mailDomain: 'openfatture.com', dnsCaa: 'yes' }), /dnsCaa must be true or false/);
  assert.throws(() => parse({ ...trio, dnsCaa: 'true' }), /require mailDomain/);
  assert.throws(() => parse({ ...trio, dmarcReportMailbox: 'dmarc' }), /require mailDomain/);
});
