import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { DataStack } from '../src/data-stack.js';
import { ApplicationStack } from '../src/application-stack.js';
import { deploymentCustomDomain } from '../src/custom-domain.js';
import { API_V1_THROTTLE, EDGE_BODY_TOO_LARGE_PATTERN, EDGE_MAX_BODY_BYTES, EDGE_PROBLEMS, EDGE_RATE_LIMITS, edgeProblemTemplate, SESSION_PATH_TRANSFORMATIONS } from '../src/api-v1.js';
import { PROBLEM_CATALOG } from '../../apps/api/src/v1/errors/catalog.js';
import { inlineCode } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

const certificateArn = 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc';
function synth(withDomain: boolean) {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-api-v1-')) });
  const env = { account: '111111111111', region: 'eu-south-1' };
  const data = new DataStack(app, 'Openfatture-prod-Data', { env, stage: 'prod' });
  const site = siteFixture('api-v1');
  const customDomain = withDomain ? deploymentCustomDomain('openfatture.it', 'Z1234567890', certificateArn) : undefined;
  const stack = new ApplicationStack(app, 'Openfatture-prod-App', { env, data, stage: 'prod', customDomain, ...site, apiCode: inlineCode(), opsCode: inlineCode(), workerCode: inlineCode(), eventsCode: inlineCode() });
  return Template.fromStack(stack);
}
const only = (template: Template, type: string) => { const all = Object.entries(template.findResources(type)); assert.equal(all.length, 1, type); return all[0]!; };

test('/v1 is a regional REST API: ANY /v1/{proxy+} and GET /health to the api Lambda, no authorizer, stage throttle 100/200', () => {
  const template = synth(true);
  const [apiId, api] = only(template, 'AWS::ApiGateway::RestApi');
  assert.deepEqual(api.Properties.EndpointConfiguration, { Types: ['REGIONAL'] });
  assert.equal(api.Properties.DisableExecuteApiEndpoint, true, 'with a domain, api.<domain> is the only way in');
  template.resourceCountIs('AWS::ApiGateway::Account', 0); // the account-wide CloudWatch role is never managed here
  // EDGE_PROBLEMS maps the 4xx default to route_not_found because none of these exist on the API.
  for (const type of ['AWS::ApiGateway::Authorizer', 'AWS::ApiGateway::ApiKey', 'AWS::ApiGateway::UsagePlan', 'AWS::ApiGateway::RequestValidator', 'AWS::ApiGateway::Model']) template.resourceCountIs(type, 0);
  assert.equal(api.Properties.Policy, undefined, 'no resource policy');
  const methods = Object.values(template.findResources('AWS::ApiGateway::Method')).map(method => method.Properties);
  assert.deepEqual(methods.map(method => method.HttpMethod).sort(), ['ANY', 'GET']);
  for (const method of methods) {
    assert.equal(method.AuthorizationType, 'NONE');
    assert.equal(method.Integration.Type, 'AWS_PROXY');
    assert.match(JSON.stringify(method.Integration.Uri), /"Api[0-9A-F]{8}","Arn"/, 'the existing api function serves /v1');
  }
  const paths = Object.values(template.findResources('AWS::ApiGateway::Resource')).map(resource => resource.Properties.PathPart).sort();
  assert.deepEqual(paths, ['health', 'v1', '{proxy+}']);
  const [, stage] = only(template, 'AWS::ApiGateway::Stage');
  assert.equal(stage.Properties.StageName, 'prod');
  assert.deepEqual(stage.Properties.MethodSettings.map(({ HttpMethod, ResourcePath, ThrottlingRateLimit, ThrottlingBurstLimit }: any) => ({ HttpMethod, ResourcePath, ThrottlingRateLimit, ThrottlingBurstLimit })),
    [{ HttpMethod: '*', ResourcePath: '/*', ThrottlingRateLimit: 100, ThrottlingBurstLimit: 200 }]);
  assert.deepEqual(API_V1_THROTTLE, { rateLimit: 100, burstLimit: 200 });
  assert.equal(stage.Properties.TracingEnabled, true);
  const format = stage.Properties.AccessLogSetting.Format as string;
  assert.doesNotMatch(format, /authorization|identity|header|querystring|sourceIp/i, 'access logs carry no credentials, headers, query strings or IPs');
  assert.match(format, /\$context\.requestId/);
  assert.match(format, /\$context\.wafResponseCode/);
  const [logsId, accessLogs] = Object.entries(template.findResources('AWS::Logs::LogGroup')).find(([id]) => id.startsWith('ApiV1AccessLogs'))!;
  assert.deepEqual(stage.Properties.AccessLogSetting.DestinationArn, { 'Fn::GetAtt': [logsId, 'Arn'] });
  assert.equal(accessLogs.DeletionPolicy, 'Retain');
  assert.equal(accessLogs.Properties.LogGroupName, undefined, 'a generated name, which the DataKey admits by prefix (ADR-0027)');
  assert.ok(accessLogs.Properties.KmsKeyId, 'encrypted with the DataKey');
  assert.deepEqual(stage.Properties.RestApiId, { Ref: apiId });
});

test('api.<domain> has a DNS-validated regional certificate, a TLS 1.2 domain, a root base-path mapping and an A alias', () => {
  const template = synth(true);
  const [certificateId] = only(template, 'AWS::CertificateManager::Certificate');
  const [domainId, domain] = only(template, 'AWS::ApiGateway::DomainName');
  assert.deepEqual(domain.Properties, { DomainName: 'api.openfatture.it', EndpointConfiguration: { Types: ['REGIONAL'] }, RegionalCertificateArn: { Ref: certificateId }, SecurityPolicy: 'TLS_1_2' });
  const [, mapping] = only(template, 'AWS::ApiGateway::BasePathMapping');
  assert.equal(mapping.Properties.BasePath, undefined, 'no base path: /v1 is part of the route');
  assert.deepEqual(mapping.Properties.DomainName, { Ref: domainId });
  template.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'api.openfatture.it.', Type: 'A', HostedZoneId: 'Z1234567890', AliasTarget: { DNSName: { 'Fn::GetAtt': [domainId, 'RegionalDomainName'] }, HostedZoneId: { 'Fn::GetAtt': [domainId, 'RegionalHostedZoneId'] } } });
  assert.equal(Object.values(template.findResources('AWS::Route53::RecordSet')).filter(record => record.Properties.Name === 'api.openfatture.it.').length, 1);
  const outputs = template.findOutputs('ApiV1Url');
  assert.deepEqual(outputs.ApiV1Url!.Value, 'https://api.openfatture.it/v1');
});

test('without a domain, /v1 stays on the execute-api URL and no DNS or certificate is created', () => {
  const template = synth(false);
  template.resourceCountIs('AWS::Route53::RecordSet', 0);
  template.resourceCountIs('AWS::CertificateManager::Certificate', 0);
  template.resourceCountIs('AWS::ApiGateway::DomainName', 0);
  const [, api] = only(template, 'AWS::ApiGateway::RestApi');
  assert.equal(api.Properties.DisableExecuteApiEndpoint, false);
  const url = JSON.stringify(template.findOutputs('ApiV1Url').ApiV1Url!.Value);
  assert.match(url, /\.execute-api\./);
  assert.match(url, /"\/v1"\]\]\}$/, 'the base URL ends with /v1 after the stage');
});

test('the regional WAF ACL edge has IP reputation and per-IP rate rules, and is associated with the REST stage', () => {
  const template = synth(true);
  const [aclId, acl] = only(template, 'AWS::WAFv2::WebACL');
  assert.equal(acl.Properties.Name, 'openfatture-prod-edge');
  assert.equal(acl.Properties.Scope, 'REGIONAL');
  assert.deepEqual(acl.Properties.DefaultAction, { Allow: {} });
  const rules = acl.Properties.Rules as any[];
  assert.deepEqual(rules.map(rule => [rule.Priority, rule.Name]), [[0, 'aws-ip-reputation'], [1, 'session-per-ip'], [2, 'api-per-ip'], [3, 'fatturapa-per-ip'], [4, 'body-too-large'], [5, 'cognito-per-ip'], [6, 'sign-in-per-ip']]);
  assert.deepEqual(rules[0].Statement, { ManagedRuleGroupStatement: { VendorName: 'AWS', Name: 'AWSManagedRulesAmazonIpReputationList' } });
  assert.deepEqual(rules[0].OverrideAction, { None: {} });
  const session = rules[1].Statement.RateBasedStatement;
  assert.deepEqual([session.Limit, session.EvaluationWindowSec, session.AggregateKeyType, rules[1].Action], [EDGE_RATE_LIMITS.sessionPerIp, 300, 'IP', { Block: {} }]);
  assert.equal(session.Limit, 100);
  const pattern = new RegExp(session.ScopeDownStatement.RegexMatchStatement.RegexString);
  const transformations = session.ScopeDownStatement.RegexMatchStatement.TextTransformations;
  assert.deepEqual(transformations.map((t: any) => [t.Priority, t.Type]), [[0, 'URL_DECODE'], [1, 'NORMALIZE_PATH_WIN'], [2, 'LOWERCASE']]);
  assert.deepEqual(SESSION_PATH_TRANSFORMATIONS, ['URL_DECODE', 'NORMALIZE_PATH_WIN', 'LOWERCASE']);
  // A model of the three WAF transformations: decode, then backslashes to slashes and `//`, `.` and `..` resolved, then lower case.
  const wafPath = (uri: string) => {
    const segments: string[] = [];
    for (const segment of decodeURIComponent(uri).replace(/\\/g, '/').split('/').slice(1)) {
      if (segment === '..') segments.pop(); else if (segment !== '.' && segment !== '') segments.push(segment);
    }
    return `/${segments.join('/')}`.toLowerCase();
  };
  for (const uri of ['/v1/session', '/v1/session/refresh', '/prod/v1/session/logout', '/v1/./session', '/v1/%2e/session', '/v1/x/../session', '/v1//session', '/v1\\session', '/V1/%53ession']) assert.ok(pattern.test(wafPath(uri)), uri);
  for (const uri of ['/v1/me', '/v1/meta/codes/session', '/health', '/dev/v1/session', '/v1/session/../me']) assert.ok(!pattern.test(wafPath(uri)), uri);
  const api = rules[2].Statement.RateBasedStatement;
  assert.deepEqual([api.Limit, api.EvaluationWindowSec, api.AggregateKeyType, api.ScopeDownStatement, rules[2].Action], [2000, 300, 'IP', undefined, { Block: {} }]);
  // PR-20: the stateless FatturaPA tools have their own, tighter per-IP budget, on the same normalised path.
  const fatturapa = rules[3].Statement.RateBasedStatement;
  assert.deepEqual([fatturapa.Limit, fatturapa.EvaluationWindowSec, fatturapa.AggregateKeyType, rules[3].Action], [300, 300, 'IP', { Block: {} }]);
  assert.equal(EDGE_RATE_LIMITS.fatturapaPerIp, 300);
  const tools = new RegExp(fatturapa.ScopeDownStatement.RegexMatchStatement.RegexString);
  assert.deepEqual(fatturapa.ScopeDownStatement.RegexMatchStatement.TextTransformations, transformations);
  for (const uri of ['/v1/fatturapa/validate', '/prod/v1/fatturapa/render', '/v1/./FatturaPA/validate']) assert.ok(tools.test(wafPath(uri)), uri);
  for (const uri of ['/v1/me', '/v1/session', '/v1/invoices/fatturapa']) assert.ok(!tools.test(wafPath(uri)), uri);
  // PR-20: a declared body of 6,000,000 bytes or more is refused at the edge with a 413 problem (it cannot fit a Lambda invoke).
  const tooLarge = rules[4];
  assert.deepEqual(tooLarge.Statement.RegexMatchStatement.FieldToMatch, { SingleHeader: { Name: 'content-length' } });
  const size = new RegExp(tooLarge.Statement.RegexMatchStatement.RegexString);
  assert.equal(tooLarge.Statement.RegexMatchStatement.RegexString, EDGE_BODY_TOO_LARGE_PATTERN);
  for (const length of [EDGE_MAX_BODY_BYTES, 6 * 1024 * 1024, 9_999_999, 10_000_000, 123_456_789]) assert.ok(size.test(String(length)), String(length));
  for (const length of [0, 1, 5_767_168, EDGE_MAX_BODY_BYTES - 1]) assert.ok(!size.test(String(length)), String(length));
  assert.ok(size.test('0006000000') && !size.test('6e6') && !size.test('-6000000'));
  const response = tooLarge.Action.Block.CustomResponse;
  assert.equal(response.ResponseCode, 413);
  assert.deepEqual(Object.fromEntries(response.ResponseHeaders.map((h: any) => [h.Name, h.Value])), { 'Cache-Control': 'no-store', 'Content-Language': 'en', 'OpenFatture-Version': '2026-12-01', 'Access-Control-Allow-Origin': 'https://openfatture.it', 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' });
  const body = acl.Properties.CustomResponseBodies[response.CustomResponseBodyKey];
  assert.equal(body.ContentType, 'APPLICATION_JSON');
  assert.deepEqual(JSON.parse(body.Content), { type: 'https://openfatture.com/docs/errors/payload_too_large', title: PROBLEM_CATALOG.payload_too_large.title.en, status: 413, detail: PROBLEM_CATALOG.payload_too_large.detail.en, code: 'payload_too_large', request_id: '${awswaf:request_id:}', retryable: false });
  // The user pool (PR-15): 100 per IP per 5 minutes on what Cognito forwards (its client-ID header), managed login and user pool API calls,
  // except the token and revocation endpoints that the token handler calls from the API's addresses (PR-19).
  const cognito = rules[5].Statement.RateBasedStatement;
  assert.deepEqual([cognito.Limit, cognito.EvaluationWindowSec, cognito.AggregateKeyType, rules[5].Action], [EDGE_RATE_LIMITS.cognitoPerIp, 300, 'IP', { Block: {} }]);
  assert.equal(cognito.Limit, 100);
  const [forwarded, except] = cognito.ScopeDownStatement.AndStatement.Statements;
  // Exempt only the exact token and revocation paths, raw (a variant spelling stays counted), on the managed-login host,
  // and never a user pool API call: those name the operation in X-Amz-Target and ignore the path.
  const [path, host, noTarget] = except.NotStatement.Statement.AndStatement.Statements;
  assert.deepEqual([path.RegexMatchStatement.FieldToMatch, path.RegexMatchStatement.TextTransformations], [{ UriPath: {} }, [{ Priority: 0, Type: 'NONE' }]]);
  const tokenPattern = new RegExp(path.RegexMatchStatement.RegexString);
  for (const uri of ['/oauth2/token', '/oauth2/revoke']) assert.ok(tokenPattern.test(uri), uri);
  for (const uri of ['/OAuth2/Token', '/oauth2/./token', '/x/../oauth2/token', '/oauth2//token', '/oauth2/authorize', '/login', '/oauth2/token/x', '/signup', '/oauth2/userInfo', '/oauth2/tokens', '/']) assert.ok(!tokenPattern.test(uri), uri);
  assert.deepEqual(host.ByteMatchStatement, { FieldToMatch: { SingleHeader: { Name: 'host' } }, PositionalConstraint: 'ENDS_WITH', SearchString: '.amazoncognito.com', TextTransformations: [{ Priority: 0, Type: 'LOWERCASE' }] });
  assert.deepEqual(noTarget.NotStatement.Statement.SizeConstraintStatement, { FieldToMatch: { SingleHeader: { Name: 'x-amz-target' } }, ComparisonOperator: 'GT', Size: 0, TextTransformations: [{ Priority: 0, Type: 'NONE' }] });
  // PR-19: each sign-in costs a pool call from the API's shared addresses, so sign-ins have their own per-IP budget.
  const signIn = rules[6].Statement.RateBasedStatement;
  assert.deepEqual([signIn.Limit, signIn.EvaluationWindowSec, signIn.AggregateKeyType, rules[6].Action], [20, 300, 'IP', { Block: {} }]);
  const [method, signInPath] = signIn.ScopeDownStatement.AndStatement.Statements;
  assert.deepEqual([method.ByteMatchStatement.FieldToMatch, method.ByteMatchStatement.PositionalConstraint, method.ByteMatchStatement.SearchString], [{ Method: {} }, 'EXACTLY', 'POST']);
  assert.deepEqual(signInPath.RegexMatchStatement.TextTransformations, transformations);
  const signInPattern = new RegExp(signInPath.RegexMatchStatement.RegexString);
  for (const uri of ['/v1/session', '/prod/v1/session', '/v1/./Session', '/v1/session/']) assert.ok(signInPattern.test(wafPath(uri)), uri);
  for (const uri of ['/v1/session/refresh', '/v1/session/logout', '/v1/sessions', '/v1/me']) assert.ok(!signInPattern.test(wafPath(uri)), uri);
  const [marker, ...byteMatches] = forwarded.OrStatement.Statements;
  assert.deepEqual(marker, { SizeConstraintStatement: { FieldToMatch: { SingleHeader: { Name: 'x-amzn-cognito-client-id' } }, ComparisonOperator: 'GT', Size: 0, TextTransformations: [{ Priority: 0, Type: 'NONE' }] } });
  const matches = byteMatches.map((statement: any) => statement.ByteMatchStatement);
  assert.deepEqual(matches.map((match: any) => [match.FieldToMatch.SingleHeader.Name, match.PositionalConstraint, match.SearchString, match.TextTransformations]), [
    ['host', 'ENDS_WITH', '.amazoncognito.com', [{ Priority: 0, Type: 'LOWERCASE' }]],
    ['x-amz-target', 'STARTS_WITH', 'awscognitoidentityproviderservice.', [{ Priority: 0, Type: 'LOWERCASE' }]],
  ]);
  for (const rule of rules) assert.equal(rule.VisibilityConfig.CloudWatchMetricsEnabled, true);
  const [, association] = only(template, 'AWS::WAFv2::WebACLAssociation');
  assert.deepEqual(association.Properties.WebACLArn, { 'Fn::GetAtt': [aclId, 'Arn'] });
  const [stageId] = only(template, 'AWS::ApiGateway::Stage');
  const [apiId] = only(template, 'AWS::ApiGateway::RestApi');
  const arn = JSON.stringify(association.Properties.ResourceArn);
  assert.ok(arn.includes(`::/restapis/",{"Ref":"${apiId}"},"/stages/",{"Ref":"${stageId}"}`), `the association targets the REST stage: ${arn}`);
});

test('API Gateway answers its own errors as English problem+json, and the templates carry no VTL beyond the request ID', () => {
  const template = synth(true);
  const responses = Object.values(template.findResources('AWS::ApiGateway::GatewayResponse')).map(resource => resource.Properties);
  assert.deepEqual(responses.map(response => response.ResponseType).sort(), ['DEFAULT_4XX', 'DEFAULT_5XX', 'EXPIRED_TOKEN', 'INTEGRATION_FAILURE', 'INTEGRATION_TIMEOUT', 'INVALID_SIGNATURE', 'MISSING_AUTHENTICATION_TOKEN', 'REQUEST_TOO_LARGE', 'RESOURCE_NOT_FOUND', 'THROTTLED', 'WAF_FILTERED']);
  for (const response of responses) {
    const problem = EDGE_PROBLEMS.find(item => item.type.responseType === response.ResponseType)!;
    const body = JSON.parse(response.ResponseTemplates['application/json']);
    assert.equal(response.StatusCode, String(PROBLEM_CATALOG[problem.code].status));
    assert.deepEqual(body, { type: `https://openfatture.com/docs/errors/${problem.code}`, title: PROBLEM_CATALOG[problem.code].title.en, status: PROBLEM_CATALOG[problem.code].status, detail: PROBLEM_CATALOG[problem.code].detail.en, code: problem.code, request_id: '$context.requestId', retryable: PROBLEM_CATALOG[problem.code].retryable });
    assert.equal(response.ResponseParameters['gatewayresponse.header.Content-Type'], "'application/problem+json'");
    assert.equal(response.ResponseParameters['gatewayresponse.header.Access-Control-Allow-Origin'], "'https://openfatture.it'");
    assert.equal(response.ResponseParameters['gatewayresponse.header.Access-Control-Allow-Credentials'], "'true'");
    assert.equal(response.ResponseParameters['gatewayresponse.header.OpenFatture-Version'], "'2026-12-01'");
    assert.equal(response.ResponseParameters['gatewayresponse.header.Content-Language'], "'en'");
    assert.equal(response.ResponseParameters['gatewayresponse.header.Access-Control-Expose-Headers'], "'Retry-After, OpenFatture-Version'");
  }
  const byType = Object.fromEntries(responses.map(response => [response.ResponseType, response]));
  assert.equal(byType.MISSING_AUTHENTICATION_TOKEN.StatusCode, '404', 'an unknown route is a 404 problem, not API Gateway’s 403');
  for (const type of ['INVALID_SIGNATURE', 'EXPIRED_TOKEN', 'DEFAULT_4XX']) assert.equal(byType[type].StatusCode, '404', `${type}: an unrouted path with Authorization: Bearer … is a 404 too`);
  assert.equal(byType.DEFAULT_5XX.StatusCode, '500');
  assert.equal(JSON.parse(byType.DEFAULT_5XX.ResponseTemplates['application/json']).code, 'internal_error');
  assert.equal(byType.WAF_FILTERED.StatusCode, '403');
  assert.equal(byType.THROTTLED.ResponseParameters['gatewayresponse.header.Retry-After'], "'1'");
  for (const problem of EDGE_PROBLEMS) assert.doesNotThrow(() => edgeProblemTemplate(problem.code));
  assert.throws(() => edgeProblemTemplate('unsupported_version'), /placeholders/, 'a {placeholder} with no gateway value is never published');
});
