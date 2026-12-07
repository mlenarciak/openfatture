import { Duration, RemovalPolicy, type Stack, aws_apigateway as apigateway, aws_certificatemanager as acm, aws_kms as kms, aws_lambda as lambda, aws_logs as logs, aws_route53 as route53, aws_route53_targets as targets, aws_wafv2 as wafv2 } from 'aws-cdk-lib';
import { PROBLEM_CATALOG, problemType, type ProblemCode } from '../../apps/api/src/v1/errors/catalog.js';
import { CURRENT_API_VERSION } from '../../apps/api/src/v1/context.js';

/** Stage throttle of the REST API (plan §2.2 "Rate limits", §4.9): 100 requests per second, bursts of 200. */
export const API_V1_THROTTLE = { rateLimit: 100, burstLimit: 200 } as const;
/** Per-IP rate rules of the regional WAF ACL `edge`, per 5-minute window (plan §4.9, SEC-05; `/v1/fatturapa*` PR-20; user pool PR-15). */
export const EDGE_RATE_LIMITS = { perIp: 2000, sessionPerIp: 100, cognitoPerIp: 100, fatturapaPerIp: 300, signInPerIp: 20, windowSeconds: 300 } as const;
/**
 * The edge refuses a declared body of this many bytes or more with `413 payload_too_large`: such a body cannot reach
 * the Lambda (a synchronous invoke carries at most 6 MB, the event included), and API Gateway would otherwise answer
 * a retryable `502`. Smaller bodies over a route's own limit get the same problem from the app.
 */
export const EDGE_MAX_BODY_BYTES = 6_000_000;
/** `Content-Length` values of 6,000,000 or more (leading zeros allowed), with no group (WAF regex supports no captures). */
export const EDGE_BODY_TOO_LARGE_PATTERN = '^0*[1-9][0-9]{7,}$|^0*[6-9][0-9]{6}$';
/** The text transformations of the `/v1/session*` scope-down match, in order. */
export const SESSION_PATH_TRANSFORMATIONS = ['URL_DECODE', 'NORMALIZE_PATH_WIN', 'LOWERCASE'] as const;

/**
 * Problems API Gateway answers itself, before the Lambda runs, in the `/v1` problem shape. A gateway response cannot
 * read `Accept-Language`, so these are in English (the API default) and carry the API Gateway request ID.
 *
 * An unrouted path is `MISSING_AUTHENTICATION_TOKEN`, or, when the request carries `Authorization: Bearer …`, a SigV4
 * parse failure of that header (`INVALID_SIGNATURE`, `EXPIRED_TOKEN` or the 4xx default). This API has no authorizer,
 * API key, usage plan, request validator, model or resource policy (an infra test keeps it so), so every other 4xx
 * the gateway raises itself also means that no method matched: the 4xx default is the same 404. Any other gateway
 * 5xx is an internal error.
 */
export const EDGE_PROBLEMS: ReadonlyArray<{ id: string; type: apigateway.ResponseType; code: ProblemCode; retryAfter?: number }> = [
  { id: 'RouteNotFound', type: apigateway.ResponseType.MISSING_AUTHENTICATION_TOKEN, code: 'route_not_found' },
  { id: 'ResourceNotFound', type: apigateway.ResponseType.RESOURCE_NOT_FOUND, code: 'route_not_found' },
  { id: 'SignatureNotFound', type: apigateway.ResponseType.INVALID_SIGNATURE, code: 'route_not_found' },
  { id: 'ExpiredTokenNotFound', type: apigateway.ResponseType.EXPIRED_TOKEN, code: 'route_not_found' },
  { id: 'Default4xx', type: apigateway.ResponseType.DEFAULT_4XX, code: 'route_not_found' },
  { id: 'Default5xx', type: apigateway.ResponseType.DEFAULT_5XX, code: 'internal_error' },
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

/**
 * The edge problem WAF itself answers (a custom response). WAF fills the request ID from its synthetic label
 * `${awswaf:request_id:}` (dynamic label interpolation), and sets `Content-Type: application/json`: a WAF custom
 * response cannot name another media type.
 */
export function wafProblemBody(code: ProblemCode): string {
  const entry = PROBLEM_CATALOG[code];
  return JSON.stringify({ type: problemType(code), title: entry.title.en, status: entry.status, detail: entry.detail.en, code, request_id: '${awswaf:request_id:}', retryable: entry.retryable });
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
      // The /v1 headers a static gateway response can carry. A gateway response cannot add `Request-Id` (it carries
      // `x-amzn-RequestId`, also in the body) and names one origin only: the web origin (the CloudFront URL of a
      // custom-domain deployment is a fallback address of the same app, and reflecting Origin would open these to all).
      responseHeaders: {
        'Content-Type': "'application/problem+json'", 'Cache-Control': "'no-store'", 'Content-Language': "'en'",
        'OpenFatture-Version': `'${CURRENT_API_VERSION}'`,
        // Credentials too: the web app's credentialed `/v1/session*` calls can then read a block or a throttle (one fixed origin).
        'Access-Control-Allow-Origin': `'${props.webOrigin}'`, 'Access-Control-Allow-Credentials': "'true'", 'Access-Control-Expose-Headers': "'Retry-After, OpenFatture-Version'", Vary: "'Origin'",
        ...(problem.retryAfter ? { 'Retry-After': `'${problem.retryAfter}'` } : {}),
      },
      templates: { 'application/json': edgeProblemTemplate(problem.code) },
    });
  }

  const acl = edgeAcl(scope, stage, props.webOrigin);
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
 * The regional WAF ACL `edge` (plan §4.9, SEC-05): the AWS IP-reputation list, a per-IP rate rule over everything it
 * protects, and stricter per-IP rules scoped to `/v1/session*` (the token handler, PR-19) and to the user pool's
 * requests. The App stack associates it with the REST stage and with UsersV2 (PR-15). Blocked REST requests get the
 * WAF_FILTERED edge problem (403 request_blocked); Cognito answers a blocked request with its own 403.
 */
/**
 * Requests to the user pool, never to the REST API: managed login pages and `/oauth2/*` on the prefix domain
 * (`<prefix>.auth.<region>.amazoncognito.com`), and user pool API calls (`X-Amz-Target:
 * AWSCognitoIdentityProviderService.*`, for example `SignUp` or `InitiateAuth`). A client that adds the header to a
 * REST request only puts itself under the lower limit.
 */
export const COGNITO_REQUESTS: wafv2.CfnWebACL.StatementProperty = {
  orStatement: { statements: [
    // Cognito marks every request it forwards, managed login included (docs.aws.amazon.com/cognito/latest/developerguide/user-pool-waf.html).
    { sizeConstraintStatement: { fieldToMatch: { singleHeader: { Name: 'x-amzn-cognito-client-id' } }, comparisonOperator: 'GT', size: 0, textTransformations: [{ priority: 0, type: 'NONE' }] } },
    { byteMatchStatement: { fieldToMatch: { singleHeader: { Name: 'host' } }, positionalConstraint: 'ENDS_WITH', searchString: '.amazoncognito.com', textTransformations: [{ priority: 0, type: 'LOWERCASE' }] } },
    { byteMatchStatement: { fieldToMatch: { singleHeader: { Name: 'x-amz-target' } }, positionalConstraint: 'STARTS_WITH', searchString: 'awscognitoidentityproviderservice.', textTransformations: [{ priority: 0, type: 'LOWERCASE' }] } },
  ] },
};

/**
 * The token handler's calls to the pool (PR-19): exactly `/oauth2/token` or `/oauth2/revoke` (no transformation, so a
 * variant spelling stays counted) on the managed-login domain, without `X-Amz-Target` (a user pool API call such as
 * `InitiateAuth` names its operation there, whatever the path). Only the API makes them, server to server from AWS's
 * shared outbound addresses, which the 100-request pool rule would soon block for every user; nothing can be guessed
 * there (codes and refresh tokens are long random values). They stay under the 2,000-request rule.
 */
export const COGNITO_TOKEN_CALLS: wafv2.CfnWebACL.StatementProperty = {
  andStatement: { statements: [
    { regexMatchStatement: { regexString: '^/oauth2/token$|^/oauth2/revoke$', fieldToMatch: { uriPath: {} }, textTransformations: [{ priority: 0, type: 'NONE' }] } },
    { byteMatchStatement: { fieldToMatch: { singleHeader: { Name: 'host' } }, positionalConstraint: 'ENDS_WITH', searchString: '.amazoncognito.com', textTransformations: [{ priority: 0, type: 'LOWERCASE' }] } },
    { notStatement: { statement: { sizeConstraintStatement: { fieldToMatch: { singleHeader: { Name: 'x-amz-target' } }, comparisonOperator: 'GT', size: 0, textTransformations: [{ priority: 0, type: 'NONE' }] } } } },
  ] },
};

function edgeAcl(scope: Stack, stage: string, webOrigin: string) {
  // No sampled requests: WAF keeps every header of a sample for 3 hours, Authorization included (plan §5.3).
  const visibility = (metricName: string) => ({ cloudWatchMetricsEnabled: true, sampledRequestsEnabled: false, metricName: `openfatture-${stage}-edge-${metricName}` });
  const perIp = (limit: number, scopeDownStatement?: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.StatementProperty => ({
    rateBasedStatement: { limit, evaluationWindowSec: EDGE_RATE_LIMITS.windowSeconds, aggregateKeyType: 'IP', ...(scopeDownStatement ? { scopeDownStatement } : {}) },
  });
  // The custom domain sends /v1/session…; the execute-api URL (no domain) prefixes the stage name. The path is
  // decoded, then normalised (`.`, `..`, `//` and `\` resolved, as the Lambda adapter's URL parser would) and lower-cased,
  // so `/v1/./session` or `/v1/x/../session` cannot skip the rule. The app also refuses such paths (src/gateway.ts).
  const paths = (prefix: string): wafv2.CfnWebACL.StatementProperty => ({
    // No group: AWS WAF's regex syntax has no capturing subexpressions.
    regexMatchStatement: { regexString: `^/v1/${prefix}|^/${stage}/v1/${prefix}`, fieldToMatch: { uriPath: {} }, textTransformations: SESSION_PATH_TRANSFORMATIONS.map((type, priority) => ({ priority, type })) },
  });
  const header = (name: string, value: string) => ({ name, value });
  const tooLarge: wafv2.CfnWebACL.RuleActionProperty = { block: { customResponse: {
    responseCode: PROBLEM_CATALOG.payload_too_large.status, customResponseBodyKey: 'payload-too-large',
    responseHeaders: [header('Cache-Control', 'no-store'), header('Content-Language', 'en'), header('OpenFatture-Version', CURRENT_API_VERSION), header('Access-Control-Allow-Origin', webOrigin), header('Access-Control-Allow-Credentials', 'true'), header('Vary', 'Origin')],
  } } };
  return new wafv2.CfnWebACL(scope, 'Edge', {
    name: `openfatture-${stage}-edge`, scope: 'REGIONAL', defaultAction: { allow: {} },
    description: 'OpenFatture edge ACL: IP reputation and per-IP rate limits for the /v1 REST API and the user pool',
    visibilityConfig: visibility('acl'),
    customResponseBodies: { 'payload-too-large': { contentType: 'APPLICATION_JSON', content: wafProblemBody('payload_too_large') } },
    rules: [
      { name: 'aws-ip-reputation', priority: 0, overrideAction: { none: {} }, visibilityConfig: visibility('ip-reputation'), statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesAmazonIpReputationList' } } },
      { name: 'session-per-ip', priority: 1, action: { block: {} }, visibilityConfig: visibility('session-per-ip'), statement: perIp(EDGE_RATE_LIMITS.sessionPerIp, paths('session')) },
      { name: 'api-per-ip', priority: 2, action: { block: {} }, visibilityConfig: visibility('api-per-ip'), statement: perIp(EDGE_RATE_LIMITS.perIp) },
      // The stateless FatturaPA tools run the worker (20 reserved executions): a tighter per-IP budget (PR-20).
      { name: 'fatturapa-per-ip', priority: 3, action: { block: {} }, visibilityConfig: visibility('fatturapa-per-ip'), statement: perIp(EDGE_RATE_LIMITS.fatturapaPerIp, paths('fatturapa')) },
      // `Name` is capitalised: singleHeader is untyped in CDK and passes to CloudFormation as written.
      { name: 'body-too-large', priority: 4, action: tooLarge, visibilityConfig: visibility('body-too-large'), statement: { regexMatchStatement: { regexString: EDGE_BODY_TOO_LARGE_PATTERN, fieldToMatch: { singleHeader: { Name: 'content-length' } }, textTransformations: [{ priority: 0, type: 'NONE' }] } } },
      { name: 'cognito-per-ip', priority: 5, action: { block: {} }, visibilityConfig: visibility('cognito-per-ip'), statement: perIp(EDGE_RATE_LIMITS.cognitoPerIp, { andStatement: { statements: [COGNITO_REQUESTS, { notStatement: { statement: COGNITO_TOKEN_CALLS } }] } }) },
      // Each sign-in costs the token handler a call to the pool from the API's shared addresses (PR-19): a junk code
      // posted from many IPs could exhaust their 2,000-request budget. 20 sign-ins per IP per 5 minutes is plenty for people.
      { name: 'sign-in-per-ip', priority: 6, action: { block: {} }, visibilityConfig: visibility('sign-in-per-ip'), statement: perIp(EDGE_RATE_LIMITS.signInPerIp, { andStatement: { statements: [
        { byteMatchStatement: { fieldToMatch: { method: {} }, positionalConstraint: 'EXACTLY', searchString: 'POST', textTransformations: [{ priority: 0, type: 'NONE' }] } },
        { regexMatchStatement: { regexString: `^/v1/session/?$|^/${stage}/v1/session/?$`, fieldToMatch: { uriPath: {} }, textTransformations: SESSION_PATH_TRANSFORMATIONS.map((type, priority) => ({ priority, type })) } },
      ] } }) },
    ],
  });
}
