import { Duration, RemovalPolicy, type Stack, aws_apigateway as apigateway, aws_certificatemanager as acm, aws_kms as kms, aws_lambda as lambda, aws_logs as logs, aws_route53 as route53, aws_route53_targets as targets, aws_wafv2 as wafv2 } from 'aws-cdk-lib';
import { PROBLEM_CATALOG, problemType, type ProblemCode } from '../../apps/api/src/v1/errors/catalog.js';

/** Stage throttle of the REST API (plan §2.2 "Rate limits", §4.9): 100 requests per second, bursts of 200. */
export const API_V1_THROTTLE = { rateLimit: 100, burstLimit: 200 } as const;
/** Per-IP rate rules of the regional WAF ACL `edge`, per 5-minute window (plan §4.9, SEC-05). */
export const EDGE_RATE_LIMITS = { perIp: 2000, sessionPerIp: 100, windowSeconds: 300 } as const;

/**
 * Problems API Gateway answers itself, before the Lambda runs, in the `/v1` problem shape. A gateway response cannot
 * read `Accept-Language`, so these are in English (the API default) and carry the API Gateway request ID.
 */
export const EDGE_PROBLEMS: ReadonlyArray<{ id: string; type: apigateway.ResponseType; code: ProblemCode; retryAfter?: number }> = [
  { id: 'RouteNotFound', type: apigateway.ResponseType.MISSING_AUTHENTICATION_TOKEN, code: 'route_not_found' },
  { id: 'ResourceNotFound', type: apigateway.ResponseType.RESOURCE_NOT_FOUND, code: 'route_not_found' },
  { id: 'WafBlocked', type: apigateway.ResponseType.WAF_FILTERED, code: 'request_blocked', retryAfter: 60 },
  { id: 'Throttled', type: apigateway.ResponseType.THROTTLED, code: 'rate_limited', retryAfter: 1 },
  { id: 'TooLarge', type: apigateway.ResponseType.REQUEST_TOO_LARGE, code: 'payload_too_large' },
  { id: 'BadGateway', type: apigateway.ResponseType.INTEGRATION_FAILURE, code: 'bad_gateway' },
  { id: 'Timeout', type: apigateway.ResponseType.INTEGRATION_TIMEOUT, code: 'gateway_timeout' },
];

/** The VTL template of an edge problem: static catalogue text plus `$context.requestId`. */
export function edgeProblemTemplate(code: ProblemCode): string {
  const entry = PROBLEM_CATALOG[code];
  const body = { type: problemType(code), title: entry.title.en, status: entry.status, detail: entry.detail.en, code, request_id: '$context.requestId', retryable: entry.retryable };
  const text = JSON.stringify(body);
  // VTL reads `#` as a directive and `$` as a reference: only the one request-ID reference may appear. A gateway
  // cannot fill catalogue {placeholders} either.
  if (/#|\{[a-z_]+\}/.test(text) || text.replace('$context.requestId', '').includes('$')) throw new Error(`edge problem ${code} must not contain VTL syntax or placeholders`);
  return text;
}

export interface PublicApiProps {
  stage: 'dev' | 'prod';
  handler: lambda.IFunction;
  encryptionKey: kms.IKey;
  /** The web origin allowed to read edge problems (CORS); the app itself answers every other CORS request. */
  webOrigin: string;
  /** api.<apex> in the apex hosted zone, with a regional certificate created and DNS-validated in-stack. */
  domain?: { apiHost: string; zone: route53.IHostedZone };
}

/**
 * The public `/v1` REST API (plan §4.1, PR-10, ADR-0010). A regional REST API rather than an HTTP API, because only a
 * REST API stage takes a WAF ACL. `ANY /v1/{proxy+}` and `GET /health` go to the existing `api` Lambda by proxy
 * integration with no API Gateway authorizer: Fastify authenticates, so API keys and session tokens share one path
 * and every error is a problem. The legacy HTTP API keeps serving `/api/*` until PR-57.
 */
export function publicApi(scope: Stack, props: PublicApiProps) {
  const { stage, handler, domain } = props;
  // Generated name (Openfatture-<stage>-App-…): the DataKey admits log groups by that prefix (ADR-0027).
  const accessLogs = new logs.LogGroup(scope, 'ApiV1AccessLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: props.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
  const api = new apigateway.RestApi(scope, 'ApiV1', {
    restApiName: `openfatture-${stage}-api-v1`,
    description: 'OpenFatture public /v1 API (Fastify on Lambda, regional WAF ACL edge)',
    endpointConfiguration: { types: [apigateway.EndpointType.REGIONAL] },
    // The CloudWatch Logs role is an account-wide API Gateway setting shared with other workloads: never managed here.
    cloudWatchRole: false,
    // With a custom domain, the domain is the only way in.
    disableExecuteApiEndpoint: Boolean(domain),
    deployOptions: {
      stageName: stage,
      throttlingRateLimit: API_V1_THROTTLE.rateLimit, throttlingBurstLimit: API_V1_THROTTLE.burstLimit,
      tracingEnabled: true,
      accessLogDestination: new apigateway.LogGroupLogDestination(accessLogs),
      // Never Authorization, other headers, the query string or the caller's IP (plan §5.3).
      accessLogFormat: apigateway.AccessLogFormat.custom(JSON.stringify({
        requestId: '$context.requestId', method: '$context.httpMethod', resource: '$context.resourcePath', status: '$context.status',
        latency: '$context.responseLatency', integrationStatus: '$context.integration.status', integrationLatency: '$context.integration.latency',
        waf: '$context.wafResponseCode', error: '$context.error.responseType',
      })),
    },
  });
  const integration = new apigateway.LambdaIntegration(handler, { proxy: true, allowTestInvoke: false, timeout: Duration.seconds(29) });
  api.root.addResource('health').addMethod('GET', integration);
  api.root.addResource('v1').addResource('{proxy+}').addMethod('ANY', integration, { authorizationType: apigateway.AuthorizationType.NONE });
  for (const problem of EDGE_PROBLEMS) {
    api.addGatewayResponse(`Edge${problem.id}`, {
      type: problem.type, statusCode: String(PROBLEM_CATALOG[problem.code].status),
      responseHeaders: {
        'Content-Type': "'application/problem+json'", 'Cache-Control': "'no-store'",
        'Access-Control-Allow-Origin': `'${props.webOrigin}'`, Vary: "'Origin'",
        ...(problem.retryAfter ? { 'Retry-After': `'${problem.retryAfter}'` } : {}),
      },
      templates: { 'application/json': edgeProblemTemplate(problem.code) },
    });
  }

  const acl = edgeAcl(scope, stage);
  // The stage ARN references the stage, so CloudFormation associates the ACL only once the stage exists.
  new wafv2.CfnWebACLAssociation(scope, 'EdgeApiV1Association', { resourceArn: api.deploymentStage.stageArn, webAclArn: acl.attrArn });

  let baseUrl = `${api.url}v1`;
  let certificate: acm.Certificate | undefined;
  if (domain) {
    certificate = new acm.Certificate(scope, 'ApiV1Certificate', { domainName: domain.apiHost, validation: acm.CertificateValidation.fromDns(domain.zone) });
    const domainName = new apigateway.DomainName(scope, 'ApiV1Domain', {
      domainName: domain.apiHost, certificate, endpointType: apigateway.EndpointType.REGIONAL, securityPolicy: apigateway.SecurityPolicy.TLS_1_2,
    });
    // No base path: the paths are /v1/… and /health exactly as Fastify routes them, on the domain and the stage alike.
    new apigateway.BasePathMapping(scope, 'ApiV1Mapping', { domainName, restApi: api, stage: api.deploymentStage });
    new route53.ARecord(scope, 'ApiV1Ipv4Alias', { zone: domain.zone, recordName: `${domain.apiHost}.`, target: route53.RecordTarget.fromAlias(new targets.ApiGatewayDomain(domainName)) });
    baseUrl = `https://${domain.apiHost}/v1`;
  }
  return { api, acl, accessLogs, certificate, baseUrl };
}

/**
 * The regional WAF ACL `edge` (plan §4.9, SEC-05): the AWS IP-reputation list, a per-IP rate rule over the whole API,
 * and a stricter per-IP rule scoped to `/v1/session*` (the token handler, PR-19). The Cognito pool is associated in
 * PR-15. Blocked requests get the WAF_FILTERED edge problem (403 request_blocked).
 */
function edgeAcl(scope: Stack, stage: string) {
  const visibility = (metricName: string) => ({ cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: `openfatture-${stage}-edge-${metricName}` });
  const perIp = (limit: number, scopeDownStatement?: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.StatementProperty => ({
    rateBasedStatement: { limit, evaluationWindowSec: EDGE_RATE_LIMITS.windowSeconds, aggregateKeyType: 'IP', ...(scopeDownStatement ? { scopeDownStatement } : {}) },
  });
  // The custom domain sends /v1/session…; the execute-api URL (no domain) prefixes the stage name.
  const sessionPaths: wafv2.CfnWebACL.StatementProperty = {
    regexMatchStatement: { regexString: `^/(${stage}/)?v1/session`, fieldToMatch: { uriPath: {} }, textTransformations: [{ priority: 0, type: 'URL_DECODE' }, { priority: 1, type: 'LOWERCASE' }] },
  };
  return new wafv2.CfnWebACL(scope, 'Edge', {
    name: `openfatture-${stage}-edge`, scope: 'REGIONAL', defaultAction: { allow: {} },
    description: 'OpenFatture edge ACL: IP reputation and per-IP rate limits for the /v1 REST API',
    visibilityConfig: visibility('acl'),
    rules: [
      { name: 'aws-ip-reputation', priority: 0, overrideAction: { none: {} }, visibilityConfig: visibility('ip-reputation'), statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesAmazonIpReputationList' } } },
      { name: 'session-per-ip', priority: 1, action: { block: {} }, visibilityConfig: visibility('session-per-ip'), statement: perIp(EDGE_RATE_LIMITS.sessionPerIp, sessionPaths) },
      { name: 'api-per-ip', priority: 2, action: { block: {} }, visibilityConfig: visibility('api-per-ip'), statement: perIp(EDGE_RATE_LIMITS.perIp) },
    ],
  });
}
