import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { buildOpenfattureApp } from '../src/build-app.js';
import { alarmsTopicName, deploymentMail } from '../src/mail-config.js';
import { stackDependencies } from '../src/stack-graph.js';
import { approvalClass, runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile, TEST_ONLY } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

const IDENTITY = 'Openfatture-prod-Identity';
const { assembly, templates, profile } = synthProfile();
// Account-portable (ADR-0001): the account and zone come from the profile, never from the test.
const ACCOUNT = profile.account, ZONE = profile.context.hostedZoneId;
const identity = Template.fromJSON(templates[IDENTITY] as Record<string, unknown>);
const record = (name: string, type: string) => Object.values(identity.findResources('AWS::Route53::RecordSet', { Properties: { Name: name, Type: type } }));

/**
 * The PR-04 contract (plan §4.9, "every alarm has an action"): once the App stack has an SNS topic or an alarm action,
 * exactly one App topic is named alarmsTopicName(stage), and every App alarm action targets it. Returns the problems.
 */
function alarmsTopicProblems(app: CfnTemplate, stage: string): string[] {
  const resources = Object.entries(app.Resources ?? {});
  const topics = resources.filter(([, resource]) => resource.Type === 'AWS::SNS::Topic');
  const actions = resources.filter(([, resource]) => resource.Type === 'AWS::CloudWatch::Alarm')
    .flatMap(([id, resource]) => ['AlarmActions', 'OKActions', 'InsufficientDataActions'].flatMap(key => (resource.Properties?.[key] ?? []).map((action: unknown) => [id, action] as const)));
  if (!topics.length && !actions.length) return [];
  const named = topics.filter(([, resource]) => resource.Properties?.TopicName === alarmsTopicName(stage));
  if (named.length !== 1) return [`the App stack needs exactly one SNS topic named ${alarmsTopicName(stage)} (found ${named.length}): the Identity alarms notify it by that name`];
  return actions.filter(([, action]) => JSON.stringify(action) !== JSON.stringify({ Ref: named[0][0] })).map(([id, action]) => `App alarm ${id} notifies ${JSON.stringify(action)}, not ${alarmsTopicName(stage)}`);
}

test('the Identity stack verifies openfatture.com in SES with Easy DKIM, MAIL FROM and the dedicated configuration set, and retains it', () => {
  identity.resourceCountIs('AWS::SES::EmailIdentity', 1);
  identity.hasResource('AWS::SES::EmailIdentity', {
    // Retained once created; a failed first create deletes it instead of orphaning it (scripts/deploy/preflight.ts retains()).
    DeletionPolicy: 'RetainExceptOnCreate', UpdateReplacePolicy: 'Retain',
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
  // SES may publish only for this account and this configuration set (confused-deputy guard), and nobody subscribes
  // until PR-38 adds the consumer: the events carry recipient addresses.
  const [configurationSet] = Object.keys(identity.findResources('AWS::SES::ConfigurationSet'));
  const [topic] = Object.keys(identity.findResources('AWS::SNS::Topic'));
  const policies = Object.values(identity.findResources('AWS::SNS::TopicPolicy'));
  assert.equal(policies.length, 1);
  assert.deepEqual(policies[0].Properties.Topics, [{ Ref: topic }]);
  assert.deepEqual(policies[0].Properties.PolicyDocument.Statement, [
    {
      Sid: '0', Effect: 'Allow', Principal: { Service: 'ses.amazonaws.com' }, Action: 'sns:Publish', Resource: { Ref: topic },
      Condition: { StringEquals: { 'AWS:SourceAccount': ACCOUNT, 'AWS:SourceArn': { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:ses:eu-south-1:${ACCOUNT}:configuration-set/`, { Ref: configurationSet }]] } } },
    },
    { Sid: 'NoSubscriberUntilPr38', Effect: 'Deny', Principal: { AWS: '*' }, Action: 'sns:Subscribe', Resource: { Ref: topic } },
  ]);
  identity.resourceCountIs('AWS::SNS::Subscription', 0);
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
    const topic = { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:sns:eu-south-1:${ACCOUNT}:openfatture-prod-alarms`]] };
    assert.deepEqual(alarm.AlarmActions, [topic]);
    assert.deepEqual(alarm.OKActions, [topic], 'reports its recovery, like every PR-04 alarm');
    assert.match(alarm.AlarmDescription, /^IT: posta OpenFatture .*; leggi infra\/README\.md#mail-identity .*\. EN: OpenFatture mail .*; read infra\/README\.md#mail-identity .*\.$/, 'Italian and English, with the runbook');
  }
});

test('the App stack honours the alarms-topic contract, and the contract catches any other name or target', () => {
  const app = templates['Openfatture-prod-App'] as CfnTemplate;
  assert.deepEqual(alarmsTopicProblems(app, 'prod'), []);
  const resources = app.Resources!;
  const [topicId] = Object.keys(resources).filter(id => resources[id].Type === 'AWS::SNS::Topic' && resources[id].Properties?.TopicName === alarmsTopicName('prod'));
  const alarmIds = Object.keys(resources).filter(id => resources[id].Type === 'AWS::CloudWatch::Alarm');
  assert.ok(topicId && alarmIds.length, 'PR-04 created the topic and wired the App alarms to it');
  const renamed = (topicName: string | undefined) => {
    const copy = structuredClone(app);
    copy.Resources![topicId].Properties = { ...copy.Resources![topicId].Properties, TopicName: topicName };
    if (topicName === undefined) delete copy.Resources![topicId].Properties!.TopicName;
    return copy;
  };
  for (const name of [undefined, 'openfatture-prod-alarm', 'openfatture-prod-alerts', 'openfatture-dev-alarms']) {
    assert.match(alarmsTopicProblems(renamed(name), 'prod').join('\n'), /exactly one SNS topic named openfatture-prod-alarms \(found 0\)/, String(name));
  }
  const duplicated = structuredClone(app);
  duplicated.Resources!.Alarms1234ABCD = { Type: 'AWS::SNS::Topic', Properties: { TopicName: alarmsTopicName('prod') } };
  assert.match(alarmsTopicProblems(duplicated, 'prod').join('\n'), /\(found 2\)/, 'a second topic of that name is ambiguous');
  const elsewhere = structuredClone(app);
  for (const id of alarmIds) elsewhere.Resources![id].Properties!.AlarmActions = [{ Ref: 'OtherTopic5678EFAB' }];
  assert.equal(alarmsTopicProblems(elsewhere, 'prod').length, alarmIds.length, 'every App alarm notifies the alarms topic');
  const arn = structuredClone(app);
  arn.Resources![alarmIds[0]].Properties!.OKActions = ['arn:aws:sns:eu-south-1:111111111111:somewhere'];
  assert.equal(alarmsTopicProblems(arn, 'prod').length, 1, 'an OK action to anything else fails too');
  const withoutTopic = structuredClone(app);
  delete withoutTopic.Resources![topicId];
  assert.match(alarmsTopicProblems(withoutTopic, 'prod').join('\n'), /\(found 0\)/, 'alarm actions without the topic fail');
});

test('Identity reads only Data, nothing reads Identity but App, and PR-15 is an owner-gated Identity + App deploy behind the SES gate', () => {
  const graph = stackDependencies(assembly.manifest, templates);
  assert.deepEqual([...graph.get(IDENTITY)!], ['Openfatture-prod-Data'], 'the Ledger and the DataKey; never App');
  for (const [name, deps] of graph) assert.equal(deps.has(IDENTITY), name === 'Openfatture-prod-App', `${name} ${name === 'Openfatture-prod-App' ? 'reads' : 'does not read'} Identity`);
  // The PR-07 state: the same profile without the pool, as deployed (no gate record yet).
  const { templates: pr07 } = synthProfile(undefined, { context: { identityPool: false, ...TEST_ONLY } });
  const { templates: withPool } = synthProfile(undefined, { context: TEST_ONLY });
  delete (pr07[IDENTITY] as CfnTemplate).Metadata;
  assert.deepEqual(pr07['Openfatture-prod-Data'], templates['Openfatture-prod-Data'], 'Data is byte-identical: Ledger, DataKey, Artifacts and the legacy pool unchanged');
  const stacks = Object.entries(withPool).map(([name, template]) => ({ name, before: pr07[name] as CfnTemplate, after: template as CfnTemplate }));
  const report = runPreflight({ stacks, domainName: 'openfatture.com' });
  assert.deepEqual(report.changedStacks, [IDENTITY, 'Openfatture-prod-App']);
  assert.deepEqual([...new Set(report.findings.map(finding => `${finding.severity} ${finding.rule}`))].sort(), ['owner cognito', 'owner gated-context', 'owner identity-stack']);
  assert.deepEqual(report.gates, [{ kind: 'ses-verified', stack: IDENTITY, identities: ['openfatture.com'] }], 'the pool deploys only once SES reports VerifiedForSendingStatus=true');
  assert.equal(approvalClass(report), 'owner');
});

/** A dev-stage app with the custom domain trio (the prod stage is synthesized only from the profile). */
function devApp(context: Record<string, string>) {
  const site = siteFixture('mail-web');
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-mail-synth-')), context: {
    stage: 'dev', domainName: 'fatture.example.it', hostedZoneId: 'Z1234567890', certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc', ...context,
  } });
  const code = lambda.Code.fromInline('exports.handler=async()=>({})');
  const stacks = buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { ...site, apiCode: code, opsCode: code, triggerCode: code });
  return { stacks, templates: Object.fromEntries(app.synth().stacks.map(stack => [stack.stackName, stack.template])) };
}

test('the mail identity is opt-in: without mailDomain there is no Identity stack; with it Data is unchanged and App gains sign-in and the fixed team sender', () => {
  const without = devApp({});
  assert.equal(without.stacks.identity, undefined);
  assert.deepEqual(Object.keys(without.templates).sort(), ['Openfatture-dev-App', 'Openfatture-dev-Data']);
  const withMail = devApp({ mailDomain: 'fatture.example.it', dmarcReportMailbox: 'dmarc', dnsCaa: 'true' });
  assert.deepEqual(withMail.templates['Openfatture-dev-Data'], without.templates['Openfatture-dev-Data'], 'Data is unchanged');
  // App: the edge ACL association with UsersV2, the two /v1 environment variables, the sign-in pool (PR-19): the
  // token handler's domain and client, the /api authorizer and config.json; and the pool's API in the CSP for the
  // sign-up page (PR-30) and one constrained permission to send team invitations.
  const app = structuredClone(withMail.templates['Openfatture-dev-App']) as CfnTemplate;
  const [association] = Object.keys(app.Resources!).filter(id => id.startsWith('EdgeUsersV2Association'));
  assert.ok(association);
  const after = app.Resources![association!].DependsOn as string[];
  assert.ok(after.includes('EdgeApiV1Association') && after.some(id => id.startsWith('ApiV1Domain')), `a new ACL reaches Cognito after the REST stage and the API domain: ${after}`);
  delete app.Resources![association!];
  const [api] = Object.keys(app.Resources!).filter(id => /^Api[0-9A-F]{8}$/.test(id));
  const variables = app.Resources![api!].Properties!.Environment.Variables;
  assert.deepEqual(Object.keys(variables).filter(key => key.startsWith('COGNITO_V2_')), ['COGNITO_V2_USER_POOL_ID', 'COGNITO_V2_CLIENT_ID']);
  assert.equal(variables.TEAM_MAIL_FROM, 'no-reply@fatture.example.it');
  assert.equal(variables.TEAM_MAIL_CONFIGURATION_SET, 'openfatture-dev');
  delete variables.TEAM_MAIL_FROM;
  delete variables.TEAM_MAIL_CONFIGURATION_SET;
  const [policy] = Object.keys(app.Resources!).filter(id => id.startsWith('ApiServiceRoleDefaultPolicy'));
  const statements = app.Resources![policy!]!.Properties!.PolicyDocument.Statement as Array<{ Action: string | string[] }>;
  const mailIndex = statements.findIndex(statement => statement.Action === 'ses:SendEmail');
  assert.ok(mailIndex >= 0);
  assert.deepEqual(statements.splice(mailIndex, 1), [{
    Action: 'ses:SendEmail', Effect: 'Allow', Condition: { StringEquals: { 'ses:FromAddress': 'no-reply@fatture.example.it' } },
    Resource: ['identity/fatture.example.it', 'configuration-set/openfatture-dev'].map(resource => ({
      'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':ses:eu-south-1:111111111111:' + resource]],
    })),
  }]);
  delete variables.COGNITO_V2_USER_POOL_ID; delete variables.COGNITO_V2_CLIENT_ID;
  const legacy = without.templates['Openfatture-dev-App'] as CfnTemplate;
  const v2Client = { 'Fn::ImportValue': 'Openfatture-dev-Identity:ExportsOutputRefWebClientV28C5F4E71978853EA' };
  assert.deepEqual([variables.COGNITO_OAUTH_DOMAIN, variables.COGNITO_OAUTH_CLIENT_ID], ['https://openfatture-dev.auth.eu-south-1.amazoncognito.com', v2Client]);
  Object.assign(variables, { COGNITO_OAUTH_DOMAIN: legacy.Resources![api!].Properties!.Environment.Variables.COGNITO_OAUTH_DOMAIN, COGNITO_OAUTH_CLIENT_ID: legacy.Resources![api!].Properties!.Environment.Variables.COGNITO_OAUTH_CLIENT_ID });
  const [authorizer] = Object.keys(app.Resources!).filter(id => app.Resources![id].Type === 'AWS::ApiGatewayV2::Authorizer');
  assert.deepEqual(app.Resources![authorizer!].Properties!.JwtConfiguration.Audience, [v2Client]);
  app.Resources![authorizer!] = legacy.Resources![authorizer!]!;
  const [web] = Object.keys(app.Resources!).filter(id => id.startsWith('WebDeploymentCustomResource'));
  assert.deepEqual(Object.values(app.Resources![web!].Properties!.SourceMarkers[1]), [{ 'Fn::GetAtt': ['HttpApiF5A9A8A7', 'ApiEndpoint'] }, v2Client], 'config.json: the legacy API, then WebClientV2 (its login URL is a literal)');
  app.Resources![web!] = legacy.Resources![web!]!;
  for (const [id, resource] of Object.entries(app.Resources!).filter(([, resource]) => resource.Type === 'AWS::CloudFront::ResponseHeadersPolicy' && !resource.Properties!.ResponseHeadersPolicyConfig.Comment?.includes('docs'))) {
    const csp = resource.Properties!.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy;
    assert.match(JSON.stringify(csp), / https:\/\/cognito-idp\.eu-south-1\.amazonaws\.com;/, `${id}: the sign-up page reaches the pool's API`);
    csp.ContentSecurityPolicy = legacy.Resources![id]!.Properties!.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy;
  }
  assert.deepEqual(app, legacy);
  Template.fromJSON(withMail.templates['Openfatture-dev-Identity'] as Record<string, unknown>).hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'openfatture-dev' });
  const noPool = devApp({ mailDomain: 'fatture.example.it', identityPool: 'false' });
  assert.deepEqual(noPool.templates['Openfatture-dev-App'], without.templates['Openfatture-dev-App'], 'identityPool=false: App as without the pool');
  assert.equal(Object.values((noPool.templates['Openfatture-dev-Identity'] as CfnTemplate).Resources!).filter(resource => resource.Type.startsWith('AWS::Cognito::')).length, 0);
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
