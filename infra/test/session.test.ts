import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ApplicationStack } from '../src/application-stack.js';
import { DataStack } from '../src/data-stack.js';
import { SESSION_LIFETIME_SECONDS } from '../../apps/api/src/v1/session-cookie.js';
import type { CfnTemplate } from '../../scripts/deploy/preflight.js';
import { inlineCode, synthProfile } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

// The session token handler's infrastructure (plan §4.6, §4.7, PR-19, ADR-0020).
const APP = 'Openfatture-prod-App', IDENTITY = 'Openfatture-prod-Identity';
const { templates } = synthProfile();
const app = Template.fromJSON(templates[APP] as Record<string, unknown>);
const resources = (templates[APP] as CfnTemplate).Resources!;
const [secret] = Object.keys(app.findResources('AWS::SecretsManager::Secret', { Properties: { Name: 'openfatture/prod/session-cookie-key' } }));

test('the cookie key: generated in-stack under openfatture/<stage>/session-cookie-key, AWS-managed encryption, not retained', () => {
  // The other App secrets are PR-24's consent IP key (infra/test/legal.test.ts) and PR-14's list-cursor key (ledger.test.ts).
  assert.deepEqual(Object.values(app.findResources('AWS::SecretsManager::Secret')).map(resource => resource.Properties.Name).sort(), ['openfatture/prod/consent-ip-key', 'openfatture/prod/cursor-hmac', 'openfatture/prod/sdicoop-client', 'openfatture/prod/session-cookie-key']);
  assert.match(secret!, /^SessionCookieKey[0-9A-F]{8}$/);
  const resource = resources[secret!]!;
  const { Tags: _tags, ...properties } = resource.Properties!;
  assert.deepEqual(properties, {
    Name: 'openfatture/prod/session-cookie-key',
    Description: 'OpenFatture session token handler: encrypts the refresh-token cookie (ADR-0020). Granted to the API function only.',
    GenerateSecretString: { ExcludePunctuation: true, IncludeSpace: false, PasswordLength: 64 },
  }, 'no SecretString in the template, no customer key (no DataKey grant), no rotation');
  assert.equal(resource.DeletionPolicy, 'Delete', 'losing it signs browsers out, nothing more');
  assert.ok(!JSON.stringify(app.findResources('AWS::SecretsManager::ResourcePolicy')).includes(`"${secret}"`), 'no resource policy on it');
});

test('only the API function reads it, with GetSecretValue and DescribeSecret on that secret alone', () => {
  const readers = Object.entries(app.findResources('AWS::IAM::Policy')).filter(([, policy]) => JSON.stringify(policy).includes(`"${secret}"`));
  assert.equal(readers.length, 1);
  const [, policy] = readers[0]!;
  const statements = policy.Properties.PolicyDocument.Statement.filter((statement: { Resource: unknown }) => JSON.stringify(statement.Resource).includes(`"${secret}"`));
  assert.deepEqual(statements.map((statement: { Action: string[] }) => ({ ...statement, Action: [...statement.Action].sort() })), [{ Action: ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue'], Effect: 'Allow', Resource: { Ref: secret } }]);
  const [api] = Object.keys(resources).filter(id => /^Api[0-9A-F]{8}$/.test(id) && resources[id]!.Type === 'AWS::Lambda::Function');
  assert.deepEqual(policy.Properties.Roles, [{ Ref: resources[api!]!.Properties!.Role['Fn::GetAtt'][0] }]);
  assert.deepEqual(resources[api!]!.Properties!.Environment.Variables.SESSION_COOKIE_KEY_ARN, { Ref: secret });
});

test('the cookie lives exactly as long as a WebClientV2 refresh token', () => {
  const [client] = Object.values((templates[IDENTITY] as CfnTemplate).Resources!).filter(resource => resource.Type === 'AWS::Cognito::UserPoolClient');
  assert.equal(client!.Properties!.TokenValidityUnits.RefreshToken, 'minutes');
  assert.equal(client!.Properties!.RefreshTokenValidity * 60, SESSION_LIFETIME_SECONDS);
});

test('CSP connect-src: the app, api.<domain>, the legacy HTTP API until PR-57 and the pool\'s API for sign-up (PR-30), nothing else; the docs CSP is unchanged', () => {
  const policies = Object.values(app.findResources('AWS::CloudFront::ResponseHeadersPolicy')).map(policy => policy.Properties.ResponseHeadersPolicyConfig);
  const csp = (config: any) => config.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy;
  const appPolicies = policies.filter(config => !config.Comment?.includes('docs'));
  assert.equal(appPolicies.length, 2, 'WebHeaders and AssetHeaders');
  const [httpApi] = Object.keys(app.findResources('AWS::ApiGatewayV2::Api'));
  for (const config of appPolicies) {
    assert.deepEqual(csp(config), { 'Fn::Join': ['', [
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.openfatture.com ",
      { 'Fn::GetAtt': [httpApi, 'ApiEndpoint'] },
      " https://cognito-idp.eu-south-1.amazonaws.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://*.amazoncognito.com",
    ]] }, 'the HTTP API endpoint (an origin, no path), the regional pool API the sign-up page calls, and no blanket https:');
  }
  const docs = policies.find(config => config.Comment?.includes('docs'))!;
  assert.match(csp(docs), /connect-src 'self';/);
  // The HTTP API's CORS names the canonical origin only, so the CSP can name the API without a dependency cycle.
  app.hasResourceProperties('AWS::ApiGatewayV2::Api', { CorsConfiguration: { AllowOrigins: ['https://openfatture.com'] } });
});

test('without a custom domain the app may reach only this Region\'s API Gateway hosts', () => {
  const stage = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-csp-')) });
  const env = { account: '111111111111', region: 'eu-south-1' };
  const data = new DataStack(stage, 'Openfatture-dev-Data', { env, stage: 'dev' });
  const application = new ApplicationStack(stage, 'Openfatture-dev-App', { env, data, stage: 'dev', ...siteFixture('csp-web'), apiCode: inlineCode(), opsCode: inlineCode() });
  const configs = Object.values(Template.fromStack(application).findResources('AWS::CloudFront::ResponseHeadersPolicy')).map(policy => policy.Properties.ResponseHeadersPolicyConfig).filter(config => !config.Comment?.includes('docs'));
  for (const config of configs) assert.match(config.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy, /connect-src 'self' https:\/\/\*\.execute-api\.eu-south-1\.amazonaws\.com;/);
  stage.synth(); // and no dependency cycle
});
