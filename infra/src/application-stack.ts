import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureReviewInbox, reviewFeature } from './vat-review.js';
import { configurationSetName } from './mail-config.js';
import { CfnOutput, Duration, Lazy, RemovalPolicy, Stack, type StackProps, aws_apigateway as restapigw, aws_apigatewayv2 as apigw, aws_apigatewayv2_authorizers as authorizers, aws_apigatewayv2_integrations as integrations, aws_certificatemanager as acm, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_cloudwatch as cloudwatch, aws_cognito as cognito, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_route53 as route53, aws_route53_targets as targets, aws_s3 as s3, aws_s3_deployment as deployment, aws_secretsmanager as secretsmanager, aws_wafv2 as wafv2 } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { DataStack } from './data-stack.js';
import type { IdentityStack } from './identity-stack.js';
import { deploymentCustomDomain, type CustomDomain } from './custom-domain.js';
import { assertStackPrefix } from './log-groups.js';
import { spaRouterCode } from './spa-router.js';
import { assetCacheHeadersCode } from './asset-cache.js';
import { DOCS_ASSET_PATH_PATTERNS, DOCS_CSP_ALLOWLIST, DOCS_KEY_PREFIX, DOCS_NOT_FOUND_PAGE, DOCS_PATH_PATTERN, DOCS_PRUNE_EXCLUDE, docsCspForBuild } from './docs-site.js';
import { alarmsTopic, DEFAULT_MONTHLY_BUDGET_USD, notify, opsMonitor, RESERVED_CONCURRENCY } from './operations.js';
import { publicApi } from './api-v1.js';
import { FATTURAPA_WORKER, fatturapaWorker } from './fatturapa-worker.js';
import type { SdiIngress } from './sdi-production-gateway.js';
import { productionSdiWorkers } from './sdi-workers.js';
import { GATED_CONTEXT_METADATA } from './protected.js';
import { eventsCore } from './events.js';
import type { ExpiryChecks } from './ops-context.js';
import type { SdiOperatorReadiness } from '../../packages/domain/src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The API's Ledger actions: what the key-value port (packages/storage) and the legacy /api store call. */
export const API_TABLE_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:ConditionCheckItem'] as const;
/** The indexes the API queries: the per-company lists of GSI1 (§4.5 AP2-AP7), never the global work queues of GSI2. */
export const API_INDEXES = ['gsi1'] as const;
/** The API's Workspace actions and prefixes (PR-31b): canonical renders and PDF downloads, live and test (plan §4.9: test under `test/`). */
export const API_RENDER_ACTIONS = ['s3:PutObject', 's3:GetObject'] as const;
export const API_RENDER_PREFIXES = ['renders/', 'test/renders/', 'downloads/pdf/', 'test/downloads/pdf/'] as const;
/** Powerful browser features the app never uses (it uses the clipboard, which stays allowed for itself). */
export const PERMISSIONS_POLICY = 'accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=(), browsing-topics=()';
/**
 * The app loads scripts from its own origin. Connections use the app and its configured APIs.
 * Managed login navigates the full page and the API redeems the code. Sign-up reaches the configured
 * Cognito API. When private reviews are enabled, only the exact S3 inbox origin joins connect-src.
 */
export function appContentSecurityPolicy(connectSources: string[]): string {
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src ${["'self'", ...connectSources].join(' ')}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://*.amazoncognito.com`;
}
interface ApplicationStackProps extends StackProps {
  data: DataStack;
  /**
   * UsersV2 and WebClientV2 (PR-15), the stage's sign-in pool (PR-19), which the edge ACL protects, and the prefix of its
   * managed-login domain: a context value, so the login URL needs no export from the Identity stack.
   */
  identity?: Required<Pick<IdentityStack, 'usersV2' | 'webClientV2'>> & { domainPrefix: string };
  stage: 'dev' | 'prod';
  multiTenant?: boolean;
  /** Anonymous, per-tab browser sandbox. Never enables anonymous API access. */
  publicDemo?: boolean;
  recurringDrafts?: boolean;
  webhookAlerts?: boolean;
  reviewUploads?: unknown;
  legalDirectory?: string;
  selfHostedCompanyId?: string;
  customDomain?: CustomDomain;
  sdiOperatorTenantId?: string;
  sdiOperatorReadiness?: SdiOperatorReadiness;
  /** Subscribed to the alarms topic; supplied only through the environment (OPENFATTURE_ALARM_EMAIL). */
  alarmEmail?: string;
  /** Certificates and SdI TEST pins the daily ops Lambda watches (infra/src/ops-context.ts). */
  expiryChecks?: ExpiryChecks;
  monthlyBudgetUsd?: number;
  /** Unit tests supply tiny local assets; production always bundles the real handlers. */
  apiCode?: lambda.Code;
  opsCode?: lambda.Code;
  workerCode?: lambda.Code;
  /** The stream router's and the scheduler's (infra/src/events.ts). */
  eventsCode?: lambda.Code;
  sdiIngress?: SdiIngress;
  verifierCode?: lambda.Code;
  webDirectory?: string;
  /** The docs build (apps/docs/dist) and the reviewed list of its inline-script hashes (apps/docs/csp-hashes.json). */
  docsDirectory?: string;
  docsCspAllowlist?: string;
}

export class ApplicationStack extends Stack {
  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const { data, stage } = props;
    // Its log groups use the DataKey, which admits only generated names under this stage's prefix (ADR-0027).
    assertStackPrefix(this.stackName, stage, 'ApplicationStack');
    if (data.stage !== stage) throw new Error(`ApplicationStack ${this.stackName} (stage ${stage}) cannot use the ${data.stage} Data stack: its DataKey admits only ${data.stage} log groups (ADR-0027)`);
    const customDomain = deploymentCustomDomain(props.customDomain?.domainName, props.customDomain?.hostedZoneId, props.customDomain?.certificateArn);
    const multiTenant = props.multiTenant ?? true;
    if (Boolean(props.sdiOperatorTenantId) !== Boolean(props.sdiOperatorReadiness)) throw new Error('SdI operator tenant and readiness must be configured together');
    if (props.sdiOperatorTenantId && !/^[a-zA-Z0-9_-]{1,80}$/.test(props.sdiOperatorTenantId)) throw new Error('Invalid SdI operator tenant ID');
    if (!multiTenant && (!props.selfHostedCompanyId || !/^[a-zA-Z0-9_-]{1,80}$/.test(props.selfHostedCompanyId))) throw new Error('selfHostedCompanyId is required in single-company mode');
    const webDirectory = props.webDirectory ?? path.join(root, 'apps/web/dist');
    if (!existsSync(path.join(webDirectory, 'index.html'))) throw new Error('Build web assets first: npm run build --workspace @openfatture/web');
    const docsDirectory = props.docsDirectory ?? path.join(root, 'apps/docs/dist');
    for (const page of ['it/index.html', 'en/index.html', DOCS_NOT_FOUND_PAGE.slice('/docs/'.length)]) {
      if (!existsSync(path.join(docsDirectory, page))) throw new Error(`Build the docs first: npm run build --workspace @openfatture/docs (${page} is missing in ${docsDirectory})`);
    }
    if (existsSync(path.join(webDirectory, 'docs'))) throw new Error(`The web build must not contain docs/: that prefix belongs to the docs deployment (${webDirectory})`);
    // Computed from the very build DocsDeployment uploads, so the header always matches the pages; any inline script
    // missing from the reviewed allowlist fails synthesis (infra/src/docs-site.ts).
    const docsCsp = docsCspForBuild(docsDirectory, props.docsCspAllowlist ?? DOCS_CSP_ALLOWLIST);
    const web = new s3.Bucket(this, 'Web', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED, versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Filled once the APIs exist (below): their origins are the app's only connect-src beyond itself.
    let connectSources: string[] = [];
    const routeRewrite = new cloudfront.Function(this, 'SpaRouter', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(spaRouterCode(customDomain?.domainName)),
    });
    const securityHeadersBehavior: cloudfront.ResponseSecurityHeadersBehavior = {
      contentTypeOptions: { override: true },
      frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
      referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
      contentSecurityPolicy: { contentSecurityPolicy: Lazy.string({ produce: () => appContentSecurityPolicy(connectSources) }), override: true },
    };
    // Sign-in is a full-page redirect, so same-origin COOP breaks no flow; the app uses only the clipboard among powerful features.
    const isolationHeaders: cloudfront.ResponseCustomHeader[] = [
      { header: 'Permissions-Policy', value: PERMISSIONS_POLICY, override: true },
      { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
    ];
    // Objects are uploaded as no-cache; this override is defence in depth for every behaviour but /assets/*.
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'WebHeaders', {
      securityHeadersBehavior,
      customHeadersBehavior: { customHeaders: [...isolationHeaders, { header: 'Cache-Control', value: 'no-cache', override: true }] },
    });
    // No Cache-Control here: custom headers apply to error responses too, and a missing asset must not be cached for a year.
    const assetHeaders = new cloudfront.ResponseHeadersPolicy(this, 'AssetHeaders', { securityHeadersBehavior, customHeadersBehavior: { customHeaders: isolationHeaders } });
    // The docs need Starlight's inline scripts: their own CSP allows exactly the reviewed hashes, never 'unsafe-inline' scripts (ARCH-07).
    const docsHeaders = new cloudfront.ResponseHeadersPolicy(this, 'DocsHeaders', {
      comment: 'OpenFatture docs at /docs/*: scripts from self or by the SHA-256 hashes of apps/docs/csp-hashes.json',
      securityHeadersBehavior: { ...securityHeadersBehavior, contentSecurityPolicy: { contentSecurityPolicy: docsCsp, override: true } },
      customHeadersBehavior: { customHeaders: [...isolationHeaders, { header: 'Cache-Control', value: 'no-cache', override: true }] },
    });
    // The edge keeps hashed assets and fonts for a year although the objects say no-cache (a minimum TTL above 0 wins);
    // each deploy invalidates /*. Origin errors keep CloudFront's 10-second error caching.
    const assetCache = new cloudfront.CachePolicy(this, 'AssetCache', {
      comment: 'OpenFatture hashed assets and fonts: one year at the edge; deploys invalidate /*',
      minTtl: Duration.days(365), defaultTtl: Duration.days(365), maxTtl: Duration.days(365),
      enableAcceptEncodingGzip: true, enableAcceptEncodingBrotli: true,
      headerBehavior: cloudfront.CacheHeaderBehavior.none(), queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(), cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    });
    const immutableAssets = new cloudfront.Function(this, 'AssetCacheHeaders', {
      runtime: cloudfront.FunctionRuntime.JS_2_0, comment: 'Immutable Cache-Control on successful /assets/* responses only',
      code: cloudfront.FunctionCode.fromInline(assetCacheHeadersCode()),
    });
    const webOrigin = origins.S3BucketOrigin.withOriginAccessControl(web);
    const cachedBehavior = (responseHeadersPolicy: cloudfront.IResponseHeadersPolicy, functionAssociations?: cloudfront.FunctionAssociation[]): cloudfront.BehaviorOptions => ({
      origin: webOrigin, viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: assetCache, responseHeadersPolicy, compress: true, ...(functionAssociations ? { functionAssociations } : {}),
    });
    const distribution = new cloudfront.Distribution(this, 'WebDistribution', {
      defaultRootObject: 'index.html',
      ...(customDomain ? { domainNames: [customDomain.domainName], certificate: acm.Certificate.fromCertificateArn(this, 'WebCertificate', customDomain.certificateArn) } : {}),
      defaultBehavior: {
        origin: webOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        responseHeadersPolicy: headers,
        functionAssociations: [{ eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: routeRewrite }],
      },
      // Vite's content-hashed bundles are immutable in browsers; /fonts/* is not hashed, so browsers revalidate it against the edge cache.
      additionalBehaviors: {
        '/assets/*': cachedBehavior(assetHeaders, [{ eventType: cloudfront.FunctionEventType.VIEWER_RESPONSE, function: immutableAssets }]),
        '/fonts/*': cachedBehavior(headers),
        // Astro's hashed bundles and Pagefind's index: edge-cached, and so compressed (gzip and Brotli); every docs
        // deploy invalidates /docs/*. They come before /docs/*, which CloudFront would match first otherwise.
        ...Object.fromEntries(DOCS_ASSET_PATH_PATTERNS.map(pattern => [pattern, cachedBehavior(docsHeaders)])),
        // The pages: the same router maps directories to index.html and never falls back to the SPA. Caching is
        // disabled like the app's HTML, so a deploy is live at once; CloudFront compresses only cached responses.
        [DOCS_PATH_PATTERN]: {
          origin: webOrigin, viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED, responseHeadersPolicy: docsHeaders,
          functionAssociations: [{ eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: routeRewrite }],
        },
      },
      // The private bucket answers 403 for a missing key. The router sends every extensionless app path to /index.html,
      // so this reaches only missing docs pages and missing files: they get the bilingual docs 404 page.
      errorResponses: [{ httpStatus: 403, responseHttpStatus: 404, responsePagePath: DOCS_NOT_FOUND_PAGE, ttl: Duration.seconds(10) }],
    });
    const cloudFrontUrl = `https://${distribution.distributionDomainName}`;
    const webUrl = customDomain ? `https://${customDomain.domainName}` : cloudFrontUrl;
    const webOrigins = customDomain ? [webUrl, cloudFrontUrl] : [webUrl];
    const zone = customDomain ? route53.HostedZone.fromHostedZoneId(this, 'WebHostedZone', customDomain.hostedZoneId) : undefined;
    if (customDomain && zone) {
      const recordProps = { zone, recordName: `${customDomain.domainName}.`, target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)) };
      new route53.ARecord(this, 'WebIpv4Alias', recordProps);
      new route53.AaaaRecord(this, 'WebIpv6Alias', recordProps);
    }
    const domain = new cognito.UserPoolDomain(this, 'HostedLogin', {
      userPool: data.userPool,
      cognitoDomain: { domainPrefix: `openfatture-${stage}-${this.account}` },
    });
    // The legacy client and domain stay deployed, unused where the stage has UsersV2, until PR-57 and OPS-B.
    const client = new cognito.UserPoolClient(this, 'WebClient', {
      userPool: data.userPool,
      generateSecret: false, preventUserExistenceErrors: true, enableTokenRevocation: true,
      // Explicit flows avoid Cognito's default REFRESH_TOKEN_AUTH, which conflicts with rotation.
      authFlows: { userSrp: true },
      accessTokenValidity: Duration.minutes(15), idTokenValidity: Duration.minutes(15), refreshTokenValidity: Duration.days(1),
      refreshTokenRotationGracePeriod: Duration.seconds(10),
      oAuth: { flows: { authorizationCodeGrant: true }, scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE], callbackUrls: webOrigins.map(origin => `${origin}/auth/callback`), logoutUrls: webOrigins.map(origin => `${origin}/`) },
    });
    // The stage's one sign-in pool (PR-19): the web app signs in with it, the token handler redeems its codes, and /v1
    // and /api verify its tokens. UsersV2 where the stage has the Identity pool (PR-15), else the legacy pool.
    const signIn = props.identity
      ? { pool: props.identity.usersV2, client: props.identity.webClientV2, loginUrl: `https://${props.identity.domainPrefix}.auth.${this.region}.amazoncognito.com` }
      : { pool: data.userPool, client, loginUrl: domain.baseUrl() };
    // The key of the token handler's refresh-token cookie (plan §4.6, ADR-0020): random, generated in-stack, never seen
    // by a person; read by the API only. A fiscal-credential resource: its creation and policy need the owner (§8.0).
    // Losing or rotating it signs every browser out, nothing more, so it is not retained.
    const sessionCookieKey = new secretsmanager.Secret(this, 'SessionCookieKey', {
      secretName: `openfatture/${stage}/session-cookie-key`,
      description: 'OpenFatture session token handler: encrypts the refresh-token cookie (ADR-0020). Granted to the API function only.',
      generateSecretString: { passwordLength: 64, excludePunctuation: true, includeSpace: false },
    });
    // The key of the IP hashes in acceptance records (PR-24, plan §5.6): HMAC-SHA256, so a table export alone cannot
    // reverse an address. Generated in-stack, read by the API only; retained, or old hashes could not be checked again.
    const consentIpKey = new secretsmanager.Secret(this, 'ConsentIpKey', {
      secretName: `openfatture/${stage}/consent-ip-key`,
      description: 'OpenFatture: HMAC key of the IP-address hashes in acceptance records (POST /v1/me/consents). Never rotate: old hashes would stop matching.',
      generateSecretString: { passwordLength: 64, excludePunctuation: true, includeSpace: false },
      // Retained once created; a failed first deploy deletes it, so a retry does not find its name taken.
      removalPolicy: RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    });
    // Signs /v1 list cursors (plan §4.6, PR-14). Secrets Manager generates the value at creation; nobody reads or sets
    // it by hand, and only the API may read it. Replacing it only invalidates outstanding cursors.
    const cursorHmac = new secretsmanager.Secret(this, 'CursorHmac', {
      secretName: `openfatture/${stage}/cursor-hmac`,
      description: 'OpenFatture /v1 list-cursor HMAC key: generated in-stack, read only by the API, never handled manually',
      generateSecretString: { passwordLength: 64, excludePunctuation: true, includeSpace: false },
    });
    // Keep log-group names generated (Openfatture-<stage>-App-…): the DataKey admits log groups by that prefix (data-stack.ts).
    const apiLogs = new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    const functionProps: Omit<lambda.FunctionProps, 'code' | 'handler'> = {
      runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64,
      memorySize: 512, timeout: Duration.seconds(29), logGroup: apiLogs,
      tracing: lambda.Tracing.ACTIVE, reservedConcurrentExecutions: RESERVED_CONCURRENCY.api,
      environment: {
        NODE_ENV: 'production', AUTH_MODE: 'cognito', TABLE_NAME: data.table.tableName,
        COGNITO_USER_POOL_ID: data.userPool.userPoolId, COGNITO_CLIENT_ID: client.userPoolClientId,
        // /v1 and /api sessions: UsersV2 where the stage has it (apps/api/src/auth.ts).
        ...(props.identity ? { COGNITO_V2_USER_POOL_ID: props.identity.usersV2.userPoolId, COGNITO_V2_CLIENT_ID: props.identity.webClientV2.userPoolClientId } : {}),
        // The session token handler (apps/api/src/v1/session.ts): the sign-in pool's domain and client, the web origin.
        COGNITO_OAUTH_DOMAIN: signIn.loginUrl, COGNITO_OAUTH_CLIENT_ID: signIn.client.userPoolClientId,
        SESSION_ORIGIN: webUrl, SESSION_REDIRECT_URI: `${webUrl}/auth/callback`, SESSION_COOKIE_KEY_ARN: sessionCookieKey.secretArn,
        ARTIFACTS_BUCKET: data.artifacts.bucketName, OUTBOX_QUEUE_URL: data.outbox.queueUrl,
        // Finalized invoices' canonical XML (PR-31b, FISC-05): the Data stack already exports the name (PR-11).
        WORKSPACE_BUCKET: data.workspace.bucketName,
        CORS_ORIGINS: webOrigins.join(','), MULTI_TENANT: String(multiTenant), CONSENT_IP_KEY_SECRET_ARN: consentIpKey.secretArn, CURSOR_HMAC_SECRET_ARN: cursorHmac.secretArn,
        ...(props.sdiOperatorTenantId && props.sdiOperatorReadiness ? { SDI_OPERATOR_TENANT_ID: props.sdiOperatorTenantId, SDI_OPERATOR_READINESS_JSON: JSON.stringify(props.sdiOperatorReadiness) } : {}),
        ...(!multiTenant ? { SELF_HOSTED_COMPANY_ID: props.selfHostedCompanyId! } : {}),
      },
    };
    const apiFunction = props.apiCode
      ? new lambda.Function(this, 'Api', { ...functionProps, runtime: lambda.Runtime.NODEJS_24_X, handler: 'index.handler', code: props.apiCode })
      : new nodejs.NodejsFunction(this, 'Api', {
          ...functionProps, entry: path.join(root, 'apps/api/src/lambda.ts'), handler: 'handler',
          depsLockFilePath: path.join(root, 'package-lock.json'), projectRoot: root,
          bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: [], format: nodejs.OutputFormat.CJS },
        });
    // Item reads and writes, transactions included, and nothing else: no Scan (the lint rule bans it, plan §5.1), no
    // batch calls and no stream reads. Granted on the table ARN alone: CDK's table grant would also cover every index
    // (`index/*`), GSI2's global work queues (PR-26) included, so the API's list index is granted by name (PR-18). The
    // DataKey actions are the ones CDK's grantReadWriteData gives, unchanged.
    iam.Grant.addToPrincipal({ grantee: apiFunction, actions: [...API_TABLE_ACTIONS], resourceArns: [data.table.tableArn] });
    data.grantIndexQuery(apiFunction, API_INDEXES);
    // Reuse the verified sender and bounce/complaint destination without changing the Identity stack.
    if (props.identity && customDomain) {
      const from = `no-reply@${customDomain.domainName}`;
      const set = configurationSetName(stage);
      apiFunction.addEnvironment('TEAM_MAIL_FROM', from);
      apiFunction.addEnvironment('TEAM_MAIL_CONFIGURATION_SET', set);
      apiFunction.addToRolePolicy(new iam.PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [this.formatArn({ service: 'ses', resource: 'identity', resourceName: customDomain.domainName }),
          this.formatArn({ service: 'ses', resource: 'configuration-set', resourceName: set })],
        conditions: { StringEquals: { 'ses:FromAddress': from } },
      }));
    }
    data.encryptionKey.grant(apiFunction, 'kms:Decrypt', 'kms:DescribeKey', 'kms:Encrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*');
    // Only the canonical renders and generated PDF attachments in Workspace. The API can read an XML for
    // the isolated renderer and sign a private PDF download. It cannot list, delete or access unrelated exports.
    // The objects use the DataKey the role already holds; the bucket's name and ARN are Data exports since PR-11.
    iam.Grant.addToPrincipal({ grantee: apiFunction, actions: [...API_RENDER_ACTIONS], resourceArns: API_RENDER_PREFIXES.map(prefix => data.workspace.arnForObjects(`${prefix}*`)) });
    // The API invokes the fatturapa worker (no data access, SEC-12) for /v1/fatturapa/* and, later, renders and imports.
    const worker = fatturapaWorker(this, { encryptionKey: data.encryptionKey, caller: apiFunction, code: props.workerCode });
    sessionCookieKey.grantRead(apiFunction);
    consentIpKey.grantRead(apiFunction);
    cursorHmac.grantRead(apiFunction);
    // Nobody but the API reads the value, administrators of this shared account included (§4.6: never read manually).
    cursorHmac.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'DenyReadExceptApi', effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()], actions: ['secretsmanager:GetSecretValue'], resources: ['*'],
      conditions: { ArnNotEquals: { 'aws:PrincipalArn': apiFunction.role!.roleArn } },
    }));
    // Artifacts and queue are reserved for the accredited transport adapter; no worker or unused grants are provisioned.
    const api = new apigw.HttpApi(this, 'HttpApi', {
      createDefaultStage: false,
      // The app runs only on the canonical origin when there is one (the SPA router redirects the CloudFront host), and
      // a literal origin keeps this API free of the distribution, so the app's CSP can name the API (no cycle).
      corsPreflight: { allowOrigins: customDomain ? [webUrl] : webOrigins, allowHeaders: ['Authorization', 'Content-Type', 'X-Company-Id', 'Idempotency-Key'], exposeHeaders: ['X-Request-Id', 'Content-Disposition', 'X-OpenFatture-Draft'], allowMethods: [apigw.CorsHttpMethod.ANY], maxAge: Duration.hours(1) },
    });
    const jwt = new authorizers.HttpUserPoolAuthorizer('CognitoJwt', signIn.pool, { userPoolClients: [signIn.client] });
    const integration = new integrations.HttpLambdaIntegration('ApiIntegration', apiFunction);
    api.addRoutes({ path: '/health', methods: [apigw.HttpMethod.GET], integration });
    // An authorized ANY route also captures OPTIONS. Preflight must succeed before the browser can send its access token.
    api.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.OPTIONS], integration, authorizer: new apigw.HttpNoneAuthorizer() });
    api.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.ANY], integration, authorizer: jwt, authorizationScopes: ['openid'] });
    // The public /v1 REST API at api.<domain>, behind the regional WAF ACL (PR-10). Same Lambda, same CORS origins.
    const apiV1 = publicApi(this, { stage, handler: apiFunction, encryptionKey: data.encryptionKey, webOrigin: webUrl, ...(customDomain && zone ? { domain: { apiHost: `api.${customDomain.domainName}`, zone } } : {}) });
    // Exact origins with a custom domain: api.<domain> and the legacy HTTP API until PR-57. Without one, both APIs'
    // generated hosts depend on the distribution (a cycle), so the app may reach this Region's API Gateway hosts.
    connectSources = customDomain ? [`https://api.${customDomain.domainName}`, api.apiEndpoint] : [`https://*.execute-api.${this.region}.amazonaws.com`];
    // The sign-up page calls UsersV2's public API itself (SignUp, ConfirmSignUp, ResendConfirmationCode; PR-30): managed
    // login cannot carry the invite code (PR-15). Unauthenticated calls with the public client's ID, never a token.
    const signUpEndpoint = props.identity ? `https://cognito-idp.${this.region}.amazonaws.com` : undefined;
    if (signUpEndpoint) connectSources.push(signUpEndpoint);
    // The same edge ACL protects UsersV2 (SEC-05). The association lives here, referencing Identity: no cycle (ARCH-01).
    // A new ACL takes minutes to reach Cognito (WAFUnavailableEntityException otherwise): the association waits for the
    // REST association and, on a first deploy, for the DNS-validated API domain, which takes minutes too.
    if (props.identity) {
      const poolAssociation = new wafv2.CfnWebACLAssociation(this, 'EdgeUsersV2Association', { resourceArn: props.identity.usersV2.userPoolArn, webAclArn: apiV1.acl.attrArn });
      for (const id of ['EdgeApiV1Association', 'ApiV1Domain']) { const after = this.node.tryFindChild(id); if (after) poolAssociation.node.addDependency(after); }
    }
    const accessLogs = new logs.LogGroup(this, 'AccessLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    new apigw.HttpStage(this, 'ApiStage', {
      httpApi: api, stageName: '$default', autoDeploy: true,
      throttle: { burstLimit: 50, rateLimit: 25 },
      accessLogSettings: { destination: new apigw.LogGroupLogDestination(accessLogs), format: restapigw.AccessLogFormat.custom(JSON.stringify({ requestId: '$context.requestId', status: '$context.status', route: '$context.routeKey', latency: '$context.responseLatency', integrationStatus: '$context.integrationStatus' })) },
    });
    const alarms = alarmsTopic(this, stage, props.alarmEmail);
    notify(alarms,
      new cloudwatch.Alarm(this, 'HttpServerErrors', { metric: api.metricServerError(), threshold: 5, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: errori 5xx dell\'API HTTP, leggi AccessLogs e ApiLogs. EN: HTTP API 5xx errors, read AccessLogs and ApiLogs.' }),
      new cloudwatch.Alarm(this, 'ApiV1ServerErrors', { alarmName: `openfatture-${stage}-api-v1-server-errors`, metric: apiV1.api.metricServerError({ period: Duration.minutes(5) }), threshold: 5, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: errori 5xx della REST API /v1, leggi ApiV1AccessLogs e ApiLogs. EN: /v1 REST API 5xx errors, read ApiV1AccessLogs and ApiLogs.' }),
      new cloudwatch.Alarm(this, 'ApiErrors', { metric: apiFunction.metricErrors(), threshold: 5, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: errori della Lambda API, leggi ApiLogs. EN: API Lambda errors, read ApiLogs.' }),
      new cloudwatch.Alarm(this, 'OutboxDeadLetters', { metric: data.outboxDlq.metricApproximateNumberOfMessagesVisible(), threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: 'IT: messaggi nella dead-letter queue dell\'outbox: il provider worker ha fallito 5 volte lo stesso job (un bug); leggi ProviderWorkerLogs (worker.run_failed) e ispeziona il messaggio (pk e sk del job) dalla console SQS. EN: messages in the outbox dead-letter queue: the provider worker failed the same job 5 times (a bug); read ProviderWorkerLogs (worker.run_failed) and inspect the message (the job\'s pk and sk) in the SQS console.' }),
      // Reserved concurrency caps the API: reaching the cap is an incident, not a silent 429.
      new cloudwatch.Alarm(this, 'FatturapaWorkerErrors', { alarmName: `openfatture-${stage}-fatturapa-worker-errors`, metric: worker.metricErrors(), threshold: 5, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: `IT: il worker fatturapa fallisce (crash, timeout di ${FATTURAPA_WORKER.timeoutSeconds} s o memoria esaurita su un file); leggi FatturapaWorkerLogs: il log riporta solo il tipo di errore, mai il documento. EN: the fatturapa worker fails (a crash, the ${FATTURAPA_WORKER.timeoutSeconds} s timeout or memory on a file); read FatturapaWorkerLogs: the log names the error type only, never the document.` }),
      new cloudwatch.Alarm(this, 'FatturapaWorkerThrottles', { alarmName: `openfatture-${stage}-fatturapa-worker-throttles`, metric: worker.metricThrottles(), threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: `IT: il worker fatturapa ha raggiunto la concorrenza riservata (${RESERVED_CONCURRENCY.fatturapaWorker}) e /v1/fatturapa risponde 503; leggi ApiV1AccessLogs per un picco di richieste. EN: the fatturapa worker reached its reserved concurrency (${RESERVED_CONCURRENCY.fatturapaWorker}) and /v1/fatturapa answers 503; read ApiV1AccessLogs for a request flood.` }),
      new cloudwatch.Alarm(this, 'ApiThrottles', { alarmName: `openfatture-${stage}-api-throttles`, metric: apiFunction.metricThrottles(), threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: `IT: l'API ha raggiunto la concorrenza riservata (${RESERVED_CONCURRENCY.api}); leggi AccessLogs per un picco di richieste e alza la riserva solo nel limite di 150 (infra/README.md). EN: the API reached its reserved concurrency (${RESERVED_CONCURRENCY.api}); read AccessLogs for a request flood and raise the reservation only within the 150 limit (infra/README.md).` }),
    );
    const expiryChecks = props.expiryChecks ?? { certificates: [], pins: [] };
    // The regional api.<domain> certificate is created here, so its ARN is known only at deploy time.
    const checks = apiV1.certificate ? { ...expiryChecks, certificates: [...expiryChecks.certificates, { arn: apiV1.certificate.certificateArn, label: `api.${customDomain!.domainName} (API Gateway, ${this.region})` }] } : expiryChecks;
    const ops = opsMonitor(this, { stage, data, topic: alarms, subscriptionExpected: Boolean(props.alarmEmail), checks, budgetUsd: props.monthlyBudgetUsd ?? DEFAULT_MONTHLY_BUDGET_USD, code: props.opsCode });
    // The stream router, the scheduler and their queues and alarms (PR-21, ADR-0028).
    if (props.webhookAlerts && !(multiTenant && props.identity && customDomain)) throw new Error('webhookAlerts requires hosted multi-tenant identity and a verified sender');
    const events = eventsCore(this, { stage, data, api: apiFunction, topic: alarms, recurringDrafts: props.recurringDrafts,
      ...(props.webhookAlerts && props.identity && customDomain ? { alerts: {
        pool: props.identity.usersV2, domain: customDomain.domainName, configurationSet: configurationSetName(stage),
      } } : {}), code: props.eventsCode });
    if (props.sdiIngress) {
      if (stage !== 'prod' || !props.identity || props.multiTenant === false) throw new Error('Production SdI requires hosted multi-tenant identity');
      productionSdiWorkers(this, { api: apiFunction, worker: events.providerWorker, data, topic: alarms,
        ingress: props.sdiIngress, code: events.providerCode, verifierCode: props.verifierCode });
    }
    const reviewUploadOrigin = configureReviewInbox(this, apiFunction, reviewFeature(props.reviewUploads, stage, props.legalDirectory),
      customDomain && props.identity && multiTenant ? webUrl : undefined);
    if (reviewUploadOrigin) connectSources.push(reviewUploadOrigin);
    if (props.recurringDrafts !== undefined || props.webhookAlerts !== undefined) {
      const meta = this.templateOptions.metadata ?? {};
      this.templateOptions.metadata = { ...meta, [GATED_CONTEXT_METADATA]: { ...meta[GATED_CONTEXT_METADATA],
        ...(props.recurringDrafts !== undefined ? { recurringDrafts: props.recurringDrafts } : {}),
        ...(props.webhookAlerts !== undefined ? { webhookAlerts: props.webhookAlerts } : {}),
      } };
    }
    const config = { ...(reviewUploadOrigin ? { reviewUploadOrigin } : {}), features: { multiTenant, publicDemo: props.publicDemo ?? false }, apiBaseUrl: api.apiEndpoint, apiV1BaseUrl: apiV1.baseUrl, auth: { mode: 'cognito', domain: signIn.loginUrl, clientId: signIn.client.userPoolClientId, redirectUri: `${webUrl}/auth/callback`, logoutUri: `${webUrl}/`, ...(signUpEndpoint ? { signUpEndpoint: `${signUpEndpoint}/` } : {}) } };
    // Both deployments share one handler Lambda (a singleton), so they share its log group.
    const deploymentLogs = new logs.LogGroup(this, 'WebDeploymentLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: data.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
    new deployment.BucketDeployment(this, 'WebDeployment', {
      sources: [deployment.Source.asset(webDirectory), deployment.Source.jsonData('config.json', config)],
      destinationBucket: web, distribution, distributionPaths: ['/*'], prune: true,
      // Excluded keys are neither uploaded nor pruned: the SPA deployment never deletes the docs.
      exclude: [DOCS_PRUNE_EXCLUDE],
      // Safe by default: only successful /assets/* responses become immutable, at the edge (infra/src/asset-cache.ts).
      cacheControl: [deployment.CacheControl.noCache()],
      logGroup: deploymentLogs,
    });
    // Its prune scope is the docs/ prefix alone.
    new deployment.BucketDeployment(this, 'DocsDeployment', {
      sources: [deployment.Source.asset(docsDirectory)],
      destinationBucket: web, destinationKeyPrefix: DOCS_KEY_PREFIX, distribution, distributionPaths: [DOCS_PATH_PATTERN], prune: true,
      cacheControl: [deployment.CacheControl.noCache()],
      logGroup: deploymentLogs,
    });
    new CfnOutput(this, 'WebUrl', { value: webUrl });
    if (customDomain) new CfnOutput(this, 'CloudFrontUrl', { value: cloudFrontUrl });
    new CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new CfnOutput(this, 'ApiV1Url', { value: apiV1.baseUrl });
    new CfnOutput(this, 'UserPoolId', { value: data.userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'CognitoDomain', { value: domain.baseUrl() });
    new CfnOutput(this, 'TableName', { value: data.table.tableName });
    new CfnOutput(this, 'ArtifactsBucket', { value: data.artifacts.bucketName });
    new CfnOutput(this, 'OutboxQueueUrl', { value: data.outbox.queueUrl });
    new CfnOutput(this, 'AlarmTopicArn', { value: alarms.topicArn });
    new CfnOutput(this, 'OpsFunctionName', { value: ops.functionName });
    new CfnOutput(this, 'FatturapaWorkerFunctionName', { value: worker.functionName });
  }
}
