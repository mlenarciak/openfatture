import { Tags, type App, type Environment, type aws_ecs as ecs, type aws_lambda as lambda } from 'aws-cdk-lib';
import { DataStack } from './data-stack.js';
import { IdentityStack } from './identity-stack.js';
import { deploymentIdentity } from './identity-config.js';
import { deploymentMail } from './mail-config.js';
import { ApplicationStack } from './application-stack.js';
import { deploymentFeatures, publicDemoFeature, recurringDraftsFeature, webhookAlertsFeature } from './features.js';
import { deploymentCustomDomain } from './custom-domain.js';
import { deploymentSdiGateway, deploymentSdiOperator } from './sdi-gateway-config.js';
import { SdiTestGatewayStack } from './sdi-gateway-stack.js';
import { assertProfileContext } from './deploy-profile.js';
import { deploymentAlarmEmail, deploymentExpiryChecks } from './ops-context.js';

/** Offline tests replace bundled code, built web assets and the Docker image; deployments never pass these. */
export interface BuildOverrides {
  apiCode?: lambda.Code;
  opsCode?: lambda.Code;
  /** The UsersV2 trigger functions (apps/api/src/identity). */
  triggerCode?: lambda.Code;
  workerCode?: lambda.Code;
  eventsCode?: lambda.Code;
  verifierCode?: lambda.Code;
  /** Tests only: a copy of legal/ for the open sign-up gate's check (infra/src/legal.ts). */
  legalDirectory?: string;
  webDirectory?: string;
  docsDirectory?: string;
  docsCspAllowlist?: string;
  sdiContainerImage?: ecs.ContainerImage;
  /** The environment the prod profile's private values are read from (default process.env). */
  profileEnv?: NodeJS.ProcessEnv;
  /** Tests only: a modified copy of infra/deploy/prod.context.json. */
  profileFile?: string;
}

/**
 * Builds every OpenFatture stack from the app's context. Stack names and construct IDs are part of the
 * deployed state: never rename them (plan §8.0, infra/src/protected.ts).
 */
export function buildOpenfattureApp(app: App, env: Environment, overrides: BuildOverrides = {}) {
  const context = (name: string) => app.node.tryGetContext(name);
  const stage = context('stage') ?? 'dev';
  if (!['dev', 'prod'].includes(stage)) throw new Error('stage must be dev or prod');
  assertProfileContext(stage, context, overrides.profileEnv, overrides.profileFile);
  const features = deploymentFeatures(context('multiTenant'), context('selfHostedCompanyId'));
  const recurringDrafts = recurringDraftsFeature(context('recurringDrafts'));
  const publicDemo = publicDemoFeature(context('publicDemo'));
  const customDomain = deploymentCustomDomain(context('domainName'), context('hostedZoneId'), context('certificateArn'));
  const sdiOperator = deploymentSdiOperator(context('sdiOperatorTenantId'), context('sdiReadinessFile'));
  const sdiGateway = deploymentSdiGateway(context, env.region ?? 'eu-south-1', env.account);
  const mail = deploymentMail(context);
  if (sdiGateway && stage !== 'prod') throw new Error('The shared sdi.openfatture.com TEST endpoint requires stage=prod');
  const alarmEmail = deploymentAlarmEmail(context('alarmEmail'));
  const expiryChecks = deploymentExpiryChecks(context, customDomain, sdiGateway);
  // Workspace accepts presigned POST uploads from the canonical web origin only (no CORS rule without a custom domain).
  const webOrigin = customDomain && `https://${customDomain.domainName}`;
  const data = new DataStack(app, `Openfatture-${stage}-Data`, { env, stage, webOrigin, terminationProtection: stage === 'prod', description: 'Openfatture retained company data and identities' });
  // Identity reads Data (the Ledger, the DataKey); App reads Identity (UsersV2 and its client). Data never reads either.
  // A mail domain requires the custom domain, so the pool's web origin always exists.
  const pool = deploymentIdentity(context, stage, Boolean(mail));
  const webhookAlerts = webhookAlertsFeature(context('webhookAlerts'));
  if (webhookAlerts && !(features.multiTenant && pool?.pool && mail && customDomain?.domainName === mail.domain)) {
    throw new Error('webhookAlerts requires hosted multi-tenant identity and the custom domain as the verified sender');
  }
  const identity = mail && pool && webOrigin ? new IdentityStack(app, `Openfatture-${stage}-Identity`, {
    env, stage, mail, data, webOrigin, identity: pool, triggerCode: overrides.triggerCode, legalDirectory: overrides.legalDirectory,
    terminationProtection: stage === 'prod', description: 'Openfatture identity: SES sending identity, DKIM, MAIL FROM, SPF and DMARC; user pool UsersV2, its triggers, app client and managed login',
  }) : undefined;
  const sdiTest = sdiGateway ? new SdiTestGatewayStack(app, `Openfatture-${stage}-SdiTest`, {
    env, config: sdiGateway, containerImage: overrides.sdiContainerImage, terminationProtection: true,
    description: sdiGateway.production ? 'Openfatture mTLS ingress with isolated SdI TEST and production receivers' : 'Openfatture isolated SdI TEST-only mTLS SOAP inbox',
  }) : undefined;
  const application = new ApplicationStack(app, `Openfatture-${stage}-App`, {
    env, data, identity: identity?.usersV2 && identity.webClientV2 && pool ? { usersV2: identity.usersV2, webClientV2: identity.webClientV2, domainPrefix: pool.domainPrefix } : undefined, stage, ...features, ...sdiOperator, publicDemo, recurringDrafts, webhookAlerts, customDomain, alarmEmail, expiryChecks,
    reviewUploads: context('reviewUploads'), legalDirectory: overrides.legalDirectory,
    sdiIngress: sdiTest?.production, verifierCode: overrides.verifierCode,
    apiCode: overrides.apiCode, opsCode: overrides.opsCode, workerCode: overrides.workerCode, eventsCode: overrides.eventsCode, webDirectory: overrides.webDirectory, docsDirectory: overrides.docsDirectory, docsCspAllowlist: overrides.docsCspAllowlist,
    terminationProtection: stage === 'prod', description: 'Openfatture web application and protected API',
  });
  Tags.of(app).add('Application', 'openfatture');
  Tags.of(app).add('Environment', stage);
  Tags.of(app).add('ManagedBy', 'cdk');
  return { data, identity, application, sdiTest };
}
