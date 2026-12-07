import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { buildOpenfattureApp } from '../src/build-app.js';
import { DataStack } from '../src/data-stack.js';
import { deploymentIdentity } from '../src/identity-config.js';
import { LOGIN_BRANDING_SETTINGS } from '../src/login-branding.js';
import { RESERVED_CONCURRENCY } from '../src/operations.js';
import { PROTECTED_RESOURCES } from '../src/protected.js';
import type { CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

const IDENTITY = 'Openfatture-prod-Identity', APP = 'Openfatture-prod-App', DATA = 'Openfatture-prod-Data';
const { templates, assembly } = synthProfile();
const identity = Template.fromJSON(templates[IDENTITY] as Record<string, unknown>);
const resources = (templates[IDENTITY] as CfnTemplate).Resources!;
const idOf = (prefix: string, type: string) => {
  const found = Object.keys(resources).filter(id => resources[id].Type === type && new RegExp(`^${prefix}(?:[0-9A-F]{8})?$`).test(id));
  assert.equal(found.length, 1, `${prefix} (${type})`);
  return found[0]!;
};
const POOL = idOf('UsersV2', 'AWS::Cognito::UserPool'), CLIENT = idOf('WebClientV2', 'AWS::Cognito::UserPoolClient');

test('UsersV2: case-insensitive, email required and re-verified, deletion protection, Essentials, password or email OTP, 12+ characters without composition rules', () => {
  assert.equal(POOL, PROTECTED_RESOURCES.find(entry => entry.id === 'UsersV2')!.deployedLogicalId, 'the logical ID pinned in infra/src/protected.ts');
  identity.hasResource('AWS::Cognito::UserPool', {
    DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', DependsOn: [Match.stringLikeRegexp('^SesIdentity')],
    Properties: {
      UserPoolName: 'openfatture-prod-users-v2', UserPoolTier: 'ESSENTIALS', DeletionProtection: 'ACTIVE',
      UsernameAttributes: ['email'], UsernameConfiguration: { CaseSensitive: false },
      Schema: [{ Name: 'email', Required: true, Mutable: true }],
      AutoVerifiedAttributes: ['email'], UserAttributeUpdateSettings: { AttributesRequireVerificationBeforeUpdate: ['email'] },
      AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: false }),
      AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }] },
      Policies: {
        PasswordPolicy: { MinimumLength: 12, RequireLowercase: false, RequireUppercase: false, RequireNumbers: false, RequireSymbols: false, TemporaryPasswordValidityDays: 3 },
        SignInPolicy: { AllowedFirstAuthFactors: ['PASSWORD', 'EMAIL_OTP'] },
      },
      MfaConfiguration: 'OPTIONAL', EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
      VerificationMessageTemplate: Match.objectLike({ DefaultEmailOption: 'CONFIRM_WITH_CODE' }),
      LambdaConfig: { PreSignUp: { 'Fn::GetAtt': [idOf('PreSignUp', 'AWS::Lambda::Function'), 'Arn'] }, CustomMessage: { 'Fn::GetAtt': [idOf('CustomMessage', 'AWS::Lambda::Function'), 'Arn'] } },
    },
  });
  const pool = resources[POOL].Properties!;
  assert.equal(pool.UserPoolAddOns, undefined, 'no threat protection: Plus is not assumed (SEC-08)');
  assert.ok(!JSON.stringify(pool).includes('custom:'), 'no custom attributes: tenancy and roles live in DynamoDB');
});

test('UsersV2 emails go through SES (DEVELOPER) from no-reply@openfatture.com and the dedicated configuration set', () => {
  identity.hasResourceProperties('AWS::Cognito::UserPool', {
    EmailConfiguration: {
      EmailSendingAccount: 'DEVELOPER', From: 'OpenFatture <no-reply@openfatture.com>',
      SourceArn: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, Match.stringLikeRegexp('^:ses:eu-south-1:\\d{12}:identity/openfatture\\.com$')]] },
      ConfigurationSet: { Ref: idOf('MailConfigurationSet', 'AWS::SES::ConfigurationSet') },
    },
  });
});

test('WebClientV2: public PKCE code flow, rotation without ALLOW_REFRESH_TOKEN_AUTH, 15-minute tokens, 30-day refresh, restricted write attributes', () => {
  const client = resources[CLIENT].Properties!;
  assert.deepEqual(client.ExplicitAuthFlows, ['ALLOW_USER_AUTH'], 'choice-based sign-in only');
  assert.ok(!client.ExplicitAuthFlows.includes('ALLOW_REFRESH_TOKEN_AUTH'), 'it conflicts with rotation; refresh goes through /oauth2/token');
  assert.deepEqual(client.RefreshTokenRotation, { Feature: 'ENABLED', RetryGracePeriodSeconds: 10 });
  assert.deepEqual([client.GenerateSecret, client.EnableTokenRevocation, client.PreventUserExistenceErrors], [false, true, 'ENABLED']);
  assert.deepEqual([client.AccessTokenValidity, client.IdTokenValidity, client.RefreshTokenValidity], [15, 15, 30 * 24 * 60]);
  assert.deepEqual(client.TokenValidityUnits, { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'minutes' });
  assert.deepEqual([client.AllowedOAuthFlows, client.AllowedOAuthScopes, client.SupportedIdentityProviders], [['code'], ['openid', 'email', 'profile'], ['COGNITO']]);
  assert.deepEqual([client.CallbackURLs, client.LogoutURLs], [['https://openfatture.com/auth/callback'], ['https://openfatture.com/']], 'the custom domain only, not the cloudfront.net host (R19)');
  assert.deepEqual([...client.WriteAttributes].sort(), ['email', 'locale', 'name', 'zoneinfo']);
  // Cognito refuses a client that cannot write a required attribute (InvalidParameterException at create).
  for (const attribute of resources[POOL].Properties!.Schema.filter((entry: { Required?: boolean }) => entry.Required)) assert.ok(client.WriteAttributes.includes(attribute.Name), attribute.Name);
  assert.deepEqual(client.ReadAttributes, ['email', 'email_verified', 'locale', 'name', 'zoneinfo']);
  assert.deepEqual(client.UserPoolId, { Ref: POOL });
});

test('managed login v2 on the prefix domain openfatture, branded, and the operators group', () => {
  identity.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'openfatture', ManagedLoginVersion: 2, UserPoolId: { Ref: POOL } });
  identity.resourceCountIs('AWS::Cognito::UserPoolDomain', 1);
  identity.hasResourceProperties('AWS::Cognito::ManagedLoginBranding', {
    UserPoolId: { Ref: POOL }, ClientId: { Ref: CLIENT }, Settings: LOGIN_BRANDING_SETTINGS,
    Assets: [Match.objectLike({ Category: 'FORM_LOGO', ColorMode: 'LIGHT', Extension: 'SVG' }), Match.objectLike({ Category: 'FAVICON_SVG', ColorMode: 'LIGHT', Extension: 'SVG' })],
  });
  identity.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: 'operators', UserPoolId: { Ref: POOL } });
  identity.resourceCountIs('AWS::Cognito::UserPoolGroup', 1);
  identity.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
  assert.deepEqual((templates[IDENTITY] as CfnTemplate).Metadata, { 'OpenFatture::GatedContext': { signupGate: 'invite' } }, 'the sign-up gate is recorded, closed');
});

test('the triggers: 5 s, reserved concurrency 3 + 2, DataKey-encrypted logs; only the pre-sign-up function updates INVCODE# and puts CONSENT# items', () => {
  const preSignUp = resources[idOf('PreSignUp', 'AWS::Lambda::Function')].Properties!;
  const customMessage = resources[idOf('CustomMessage', 'AWS::Lambda::Function')].Properties!;
  assert.deepEqual([preSignUp.Timeout, preSignUp.ReservedConcurrentExecutions, customMessage.Timeout, customMessage.ReservedConcurrentExecutions], [5, 3, 5, 2]);
  assert.equal(RESERVED_CONCURRENCY.preSignUp + RESERVED_CONCURRENCY.customMessage, 5);
  assert.deepEqual(preSignUp.Environment.Variables, { TABLE_NAME: { 'Fn::ImportValue': `${DATA}:ExportsOutputRefLedgerB73797523D89D608` }, SIGNUP_GATE: 'invite' });
  assert.equal(customMessage.Environment, undefined, 'the custom-message trigger reads nothing');
  for (const group of Object.values(identity.findResources('AWS::Logs::LogGroup'))) {
    assert.deepEqual(group.Properties.KmsKeyId, { 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttDataKey17AFBB84ArnCE2A1BC6` });
    assert.equal(group.Properties.RetentionInDays, 30);
  }
  const policies = Object.values(identity.findResources('AWS::IAM::Policy'));
  assert.equal(policies.length, 1, 'the custom-message role has no policy beyond basic logging');
  assert.deepEqual(policies[0].Properties.PolicyDocument.Statement, [
    { Action: 'dynamodb:UpdateItem', Effect: 'Allow', Resource: { 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC` }, Condition: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['INVCODE#*'] } } },
    // PR-24: the acceptance records of the sign-up, in their own partition (never USER#, where memberships live).
    { Action: 'dynamodb:PutItem', Effect: 'Allow', Resource: { 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC` }, Condition: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['CONSENT#*'] }, StringEqualsIfExists: { 'dynamodb:ReturnValues': 'NONE' } } },
    { Action: ['kms:Decrypt', 'kms:DescribeKey', 'kms:Encrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*'], Effect: 'Allow', Resource: { 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttDataKey17AFBB84ArnCE2A1BC6` }, Condition: { StringEquals: { 'kms:ViaService': 'dynamodb.eu-south-1.amazonaws.com' } } },
  ]);
  for (const role of Object.values(identity.findResources('AWS::IAM::Role'))) {
    assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement.map((statement: any) => statement.Principal), [{ Service: 'lambda.amazonaws.com' }]);
  }
  // Cognito may invoke each trigger, for this pool only.
  const permissions = Object.values(identity.findResources('AWS::Lambda::Permission'));
  assert.equal(permissions.length, 2);
  for (const permission of permissions) assert.deepEqual([permission.Properties.Principal, permission.Properties.SourceArn], ['cognito-idp.amazonaws.com', { 'Fn::GetAtt': [POOL, 'Arn'] }]);
});

test('App: the edge ACL protects UsersV2, and the web app, the token handler, /v1 and /api all use UsersV2 and WebClientV2 (PR-19)', () => {
  const app = Template.fromJSON(templates[APP] as Record<string, unknown>);
  const [acl] = Object.keys(app.findResources('AWS::WAFv2::WebACL'));
  app.hasResourceProperties('AWS::WAFv2::WebACLAssociation', { ResourceArn: { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputFnGetAttUsersV2ECFEBCAEArnDBD13541` }, WebACLArn: { 'Fn::GetAtt': [acl, 'Arn'] } });
  app.resourceCountIs('AWS::WAFv2::WebACLAssociation', 2);
  app.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({
    COGNITO_USER_POOL_ID: { 'Fn::ImportValue': `${DATA}:ExportsOutputRefUsers0A0EEA89A1309EA5` },
    COGNITO_V2_USER_POOL_ID: { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputRefUsersV2ECFEBCAED42DC0F5` },
    COGNITO_V2_CLIENT_ID: { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputRefWebClientV28C5F4E71978853EA` },
  }) } });
  app.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({
    COGNITO_OAUTH_DOMAIN: 'https://openfatture.auth.eu-south-1.amazoncognito.com',
    COGNITO_OAUTH_CLIENT_ID: { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputRefWebClientV28C5F4E71978853EA` },
    SESSION_ORIGIN: 'https://openfatture.com', SESSION_REDIRECT_URI: 'https://openfatture.com/auth/callback',
  }) } });
  // The login URL is built from the prefix context: App imports nothing new from Identity.
  assert.equal(identity.toJSON().Outputs.ExportsOutputRefLoginV285AE2E3BD0ACC585, undefined);
  const [authorizer] = Object.values(app.findResources('AWS::ApiGatewayV2::Authorizer'));
  assert.deepEqual(authorizer.Properties.JwtConfiguration, {
    Audience: [{ 'Fn::ImportValue': `${IDENTITY}:ExportsOutputRefWebClientV28C5F4E71978853EA` }],
    Issuer: { 'Fn::Join': ['', ['https://cognito-idp.eu-south-1.amazonaws.com/', { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputRefUsersV2ECFEBCAED42DC0F5` }]] },
  }, '/api verifies the pool the web app signs in with');
  const [deployment] = Object.values(app.findResources('Custom::CDKBucketDeployment')).filter(resource => JSON.stringify(resource).includes('WebClientV2'));
  assert.ok(deployment, 'config.json carries WebClientV2');
  // The sign-up page (PR-30) calls the pool's regional API, named in config.json and allowed by the CSP (session.test.ts).
  const configs = readdirSync(assembly.directory).filter(name => name.startsWith('asset.')).map(name => path.join(assembly.directory, name, 'config.json')).filter(file => existsSync(file));
  assert.deepEqual(configs.map(file => (JSON.parse(readFileSync(file, 'utf8')) as { auth: { signUpEndpoint?: string } }).auth.signUpEndpoint), ['https://cognito-idp.eu-south-1.amazonaws.com/']);
  assert.ok(!JSON.stringify(deployment).includes('WebClient697086FD'), 'and no longer the legacy client');
});

test('Data keeps the legacy pool exported even when App stops importing it', () => {
  const data = (templates[DATA] as CfnTemplate).Outputs!;
  assert.deepEqual(data.ExportsOutputRefUsers0A0EEA89A1309EA5, { Value: { Ref: 'Users0A0EEA89' }, Export: { Name: `${DATA}:ExportsOutputRefUsers0A0EEA89A1309EA5` } });
  const alone = Template.fromStack(new DataStack(new App(), DATA, { env: { account: '111111111111', region: 'eu-south-1' }, stage: 'prod' }));
  assert.deepEqual(alone.toJSON().Outputs.ExportsOutputRefUsers0A0EEA89A1309EA5.Export, { Name: `${DATA}:ExportsOutputRefUsers0A0EEA89A1309EA5` });
});

test('identity context: the prefix domain, the closed gate and identityPool are validated, and need mailDomain', () => {
  const parse = (context: Record<string, unknown>, stage = 'prod', mail = true) => deploymentIdentity(key => context[key], stage, mail);
  assert.deepEqual(parse({}), { domainPrefix: 'openfatture', signupGate: 'invite', pool: true });
  assert.deepEqual(parse({}, 'dev'), { domainPrefix: 'openfatture-dev', signupGate: 'invite', pool: true });
  assert.deepEqual(parse({ authDomainPrefix: 'openfatture-login', signupGate: 'invite', identityPool: 'false' }), { domainPrefix: 'openfatture-login', signupGate: 'invite', pool: false });
  for (const authDomainPrefix of ['OpenFatture', 'open_fatture', '-openfatture', 'openfatture-', 'my-cognito', 'aws-openfatture', 'x'.repeat(64), '']) assert.throws(() => parse({ authDomainPrefix }), /authDomainPrefix/, authDomainPrefix);
  // `open` parses; the build then requires reviewed legal pages (infra/test/legal.test.ts).
  assert.deepEqual(parse({ signupGate: 'open' }), { domainPrefix: 'openfatture', signupGate: 'open', pool: true });
  assert.throws(() => parse({ signupGate: 'closed' }), /signupGate must be invite or open/);
  assert.throws(() => parse({ identityPool: 'no' }), /identityPool must be true or false/);
  assert.equal(parse({}, 'prod', false), undefined);
  for (const key of ['authDomainPrefix', 'identityPool', 'signupGate']) assert.throws(() => parse({ [key]: 'invite' }, 'prod', false), /require mailDomain/);
});

test('without the triggerCode override the triggers are bundled from apps/api/src/identity (esbuild, offline)', () => {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-triggers-')), context: {
    stage: 'dev', domainName: 'fatture.example.it', hostedZoneId: 'Z1234567890', certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc', mailDomain: 'fatture.example.it',
  } });
  const code = lambda.Code.fromInline('exports.handler=async()=>({})');
  const { identity: stack } = buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { ...siteFixture('triggers-web'), apiCode: code, opsCode: code });
  const functions = Object.values(Template.fromStack(stack!).findResources('AWS::Lambda::Function'));
  assert.equal(functions.length, 2);
  for (const fn of functions) assert.deepEqual([fn.Properties.Handler, typeof fn.Properties.Code.S3Key, fn.Properties.Runtime], ['index.handler', 'string', 'nodejs24.x']);
});
