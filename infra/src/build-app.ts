import { Tags, type App, type Environment, type aws_ecs as ecs, type aws_lambda as lambda } from 'aws-cdk-lib';
import { DataStack } from './data-stack.js';
import { IdentityStack } from './identity-stack.js';
import { deploymentMail } from './mail-config.js';
import { ApplicationStack } from './application-stack.js';
import { deploymentFeatures, publicDemoFeature } from './features.js';
import { deploymentCustomDomain } from './custom-domain.js';
import { deploymentSdiGateway, deploymentSdiOperator } from './sdi-gateway-config.js';
import { SdiTestGatewayStack } from './sdi-gateway-stack.js';
import { assertProfileContext } from './deploy-profile.js';
import { deploymentAlarmEmail, deploymentExpiryChecks } from './ops-context.js';

/** Offline tests replace bundled code, built web assets and the Docker image; deployments never pass these. */
export interface BuildOverrides {
  apiCode?: lambda.Code;
  opsCode?: lambda.Code;
  workerCode?: lambda.Code;
  webDirectory?: string;
  docsDirectory?: string;
  docsCspAllowlist?: string;
  sdiContainerImage?: ecs.ContainerImage;
  /** The environment the prod profile's private values are read from (default process.env). */
  profileEnv?: NodeJS.ProcessEnv;
}

/**
 * Builds every OpenFatture stack from the app's context. Stack names and construct IDs are part of the
 * deployed state: never rename them (plan §8.0, infra/src/protected.ts).
 */
export function buildOpenfattureApp(app: App, env: Environment, overrides: BuildOverrides = {}) {
  const context = (name: string) => app.node.tryGetContext(name);
  const stage = context('stage') ?? 'dev';
  if (!['dev', 'prod'].includes(stage)) throw new Error('stage must be dev or prod');
  assertProfileContext(stage, context, overrides.profileEnv);
  const features = deploymentFeatures(context('multiTenant'), context('selfHostedCompanyId'));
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
  // Identity references no other stack yet (PR-15 adds Data reads); App and Data never reference Identity's mail resources.
  const identity = mail ? new IdentityStack(app, `Openfatture-${stage}-Identity`, { env, stage, mail, terminationProtection: stage === 'prod', description: 'Openfatture sending identity: SES domain, DKIM, MAIL FROM, configuration set, SPF and DMARC' }) : undefined;
  const application = new ApplicationStack(app, `Openfatture-${stage}-App`, {
    env, data, stage, ...features, ...sdiOperator, publicDemo, customDomain, alarmEmail, expiryChecks,
    apiCode: overrides.apiCode, opsCode: overrides.opsCode, workerCode: overrides.workerCode, webDirectory: overrides.webDirectory, docsDirectory: overrides.docsDirectory, docsCspAllowlist: overrides.docsCspAllowlist,
    terminationProtection: stage === 'prod', description: 'Openfatture web application and protected API',
  });
  const sdiTest = sdiGateway ? new SdiTestGatewayStack(app, `Openfatture-${stage}-SdiTest`, { env, config: sdiGateway, containerImage: overrides.sdiContainerImage, terminationProtection: true, description: 'Openfatture isolated SdI TEST-only mTLS SOAP inbox' }) : undefined;
  Tags.of(app).add('Application', 'openfatture');
  Tags.of(app).add('Environment', stage);
  Tags.of(app).add('ManagedBy', 'cdk');
  return { data, identity, application, sdiTest };
}
