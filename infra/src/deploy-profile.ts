import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewFeature } from './vat-review.js';
import { deploymentCustomDomain } from './custom-domain.js';
import { deploymentFeatures, publicDemoFeature, recurringDraftsFeature, webhookAlertsFeature } from './features.js';
import { deploymentMail, MAIL_CONTEXT_KEYS } from './mail-config.js';
import { deploymentIdentity, IDENTITY_CONTEXT_KEYS } from './identity-config.js';
import { assertLegalReady, futureLegalVersions } from './legal.js';
import { deploymentSdiGateway, deploymentSdiOperator } from './sdi-gateway-config.js';
import { OWNER_GATED_CONTEXT_KEYS, stackRole } from './protected.js';
import { deploymentAlarmEmail, deploymentExpiryChecks } from './ops-context.js';

/**
 * A checked-in, non-secret deploy profile (infra/deploy/<stage>.context.json). It removes context drift (R9):
 * every synth, diff and deploy of the stage uses exactly these values. Private values (an e-mail address,
 * a local file path) are never committed; the profile names the environment variable that carries them.
 */
export interface DeployProfile {
  stage: 'dev' | 'prod';
  account: string;
  region: string;
  stacks: string[];
  context: Record<string, string>;
  /** Values read from the environment, with the placeholder that replaces them in saved diffs. */
  redactions: Array<{ value: string; placeholder: string }>;
  /** The environment variables the profile reads; plan and deploy must run with the same values. */
  environment: Array<{ key: string; variable: string; required: boolean; set: boolean }>;
  /** Optional: caller ARN prefixes (sts get-caller-identity) allowed to run owner-gated deploys. */
  ownerPrincipalArns?: string[];
}

/** The checked-in profile of a stage (only prod has one). */
export const profilePath = (stage: string) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), `../deploy/${stage}.context.json`);
/** Context key that `npm run deploy:prod` sets to profileDigest(); a stage=prod synth without it is refused. */
export const PROFILE_MARKER = 'deployProfileSha';

export const CONTEXT_KEYS = new Set([
  'stage', 'publicDemo', 'multiTenant', 'selfHostedCompanyId', 'domainName', 'hostedZoneId', 'certificateArn',
  'sdiGateway', 'sdiServerCertificateArn', 'sdiTruststoreBucketName', 'sdiTruststoreKey', 'sdiTruststoreVersion',
  'sdiTestPeerSha256', 'sdiProviderContext', 'sdiReceiverDesiredCount', 'sdiOperatorTenantId', 'sdiReadinessFile', 'alarmEmail', ...MAIL_CONTEXT_KEYS, ...IDENTITY_CONTEXT_KEYS, ...OWNER_GATED_CONTEXT_KEYS,
  'sdiTestPeerNotAfter', 'sdiProdPeerSha256', 'sdiClientSha256', 'sdiTransmitter', 'sdiRecipientCode',
]);
/** Keys that identify a person or a workstation: only ever supplied through the environment. */
const PRIVATE_KEYS = new Set(['sdiReadinessFile', 'alarmEmail']);

type EnvSource = { variable: string; required: boolean };

export function loadDeployProfile(file: string, env: NodeJS.ProcessEnv = process.env): DeployProfile {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`deploy profile ${file} is not readable JSON`); }
  const fail = (message: string): never => { throw new Error(`deploy profile ${file}: ${message}`); };
  const { account, region, stacks, context = {}, environmentContext = {}, ownerPrincipalArns } = raw as { account: unknown; region: unknown; stacks: unknown; context?: Record<string, unknown>; environmentContext?: Record<string, EnvSource>; ownerPrincipalArns?: unknown };
  for (const key of Object.keys(raw)) if (!['$comment', 'account', 'region', 'stacks', 'context', 'environmentContext', 'ownerPrincipalArns'].includes(key)) fail(`unknown field ${key}`);
  if (ownerPrincipalArns !== undefined && (!Array.isArray(ownerPrincipalArns) || !ownerPrincipalArns.length || ownerPrincipalArns.some(arn => typeof arn !== 'string' || !/^arn:aws:(?:iam|sts)::\d{12}:\S+$/.test(arn)))) fail('ownerPrincipalArns must be a non-empty list of IAM or STS ARN prefixes');
  if (typeof account !== 'string' || !/^\d{12}$/.test(account)) fail('account must be a 12-digit AWS account ID');
  if (typeof region !== 'string' || !/^[a-z]{2}-[a-z]+-\d$/.test(region)) fail('region must be an AWS Region code');
  const resolved: Record<string, string> = {};
  const redactions: DeployProfile['redactions'] = [];
  const environment: DeployProfile['environment'] = [];
  for (const [key, value] of Object.entries(context)) {
    if (!CONTEXT_KEYS.has(key)) fail(`unknown context key ${key}`);
    if (PRIVATE_KEYS.has(key)) fail(`${key} must come from environmentContext, never from the committed file`);
    if (typeof value !== 'string' && typeof value !== 'boolean') fail(`${key} must be a string or a boolean`);
    // A pin list uses '@' before a notAfter instant (fingerprint@YYYY-MM-DDTHH:MM:SSZ); deploymentSdiGateway below parses it strictly.
    if (typeof value === 'string' && (['sdiTestPeerSha256', 'sdiProdPeerSha256', 'sdiClientSha256'].includes(key) ? /-----BEGIN|PRIVATE KEY/ : /@|-----BEGIN|PRIVATE KEY/).test(value)) fail(`${key} looks like an e-mail address or key material; supply it through environmentContext`);
    resolved[key] = String(value);
  }
  for (const [key, source] of Object.entries(environmentContext)) {
    if (!CONTEXT_KEYS.has(key) || key in context) fail(`environmentContext.${key} is unknown or also set in context`);
    if (!source || typeof source.variable !== 'string' || !/^OPENFATTURE_[A-Z0-9_]+$/.test(source.variable) || typeof source.required !== 'boolean') fail(`environmentContext.${key} needs {"variable": "OPENFATTURE_…", "required": true|false}`);
    const value = env[source.variable];
    environment.push({ key, variable: source.variable, required: source.required, set: !!value });
    if (value) { resolved[key] = value; redactions.push({ value, placeholder: `<${source.variable}>` }); }
    else if (source.required) fail(`set ${source.variable} (${key}) before running the deploy tooling`);
  }
  const stage = resolved.stage;
  if (stage !== 'dev' && stage !== 'prod') fail('context.stage must be dev or prod');
  // The same parsers the CDK app uses: a profile that would not synthesize fails here, before any AWS call.
  const read = (name: string) => resolved[name];
  const { multiTenant } = deploymentFeatures(read('multiTenant'), read('selfHostedCompanyId'));
  publicDemoFeature(read('publicDemo'));
  recurringDraftsFeature(read('recurringDrafts'));
  reviewFeature(read('reviewUploads'), String(stage));
  const customDomain = deploymentCustomDomain(read('domainName'), read('hostedZoneId'), read('certificateArn'));
  deploymentSdiOperator(read('sdiOperatorTenantId'), read('sdiReadinessFile'));
  const sdiGateway = deploymentSdiGateway(read, region as string, account as string);
  deploymentAlarmEmail(read('alarmEmail'));
  deploymentExpiryChecks(read, customDomain, sdiGateway);
  const mail = deploymentMail(read);
  // An open sign-up gate fails here, before any AWS call, while the legal pages are drafts (the synth checks it too).
  const identity = deploymentIdentity(read, stage, Boolean(mail));
  if (identity?.signupGate === 'open') assertLegalReady();
  if (webhookAlertsFeature(read('webhookAlerts')) && !(multiTenant && identity?.pool && mail && customDomain?.domainName === mail.domain)) {
    fail('webhookAlerts requires hosted multi-tenant identity and a verified sender');
  }
  // A legal text is published under the date of its version: never before that date (sign-ups would declare it early).
  const future = futureLegalVersions();
  if (future.length) fail(future.join('; '));
  const expected = [`Openfatture-${stage}-Data`, ...(mail ? [`Openfatture-${stage}-Identity`] : []), `Openfatture-${stage}-App`, ...(sdiGateway ? [`Openfatture-${stage}-SdiTest`] : [])];
  if (!Array.isArray(stacks) || stacks.some(name => typeof name !== 'string' || !stackRole(name) || !name.startsWith(`Openfatture-${stage}-`))) fail(`stacks must list Openfatture-${stage}-* stacks`);
  for (const name of expected) if (!(stacks as string[]).includes(name)) fail(`stacks must include ${name}`);
  return { stage: stage as 'dev' | 'prod', account: account as string, region: region as string, stacks: stacks as string[], context: resolved, redactions, environment, ...(ownerPrincipalArns ? { ownerPrincipalArns: ownerPrincipalArns as string[] } : {}) };
}

/** Digest of the resolved context (environment values redacted): binds a plan to its deploy and to the CDK app. */
export function profileDigest(profile: DeployProfile): string {
  return createHash('sha256').update(redact(contextArguments(profile).join('\n'), profile)).digest('hex');
}

/**
 * The deploy boundary inside the CDK app (plan §8.0, R9): a stage=prod synthesis must carry exactly the checked-in
 * profile, plus the marker that only `npm run deploy:prod` sets. Hand-typed `-c stage=prod` deploys
 * (`npm run infra:deploy`, raw `cdk deploy`) fail here instead of reverting the domain or operator context.
 */
export function assertProfileContext(stage: string, context: (key: string) => unknown, env: NodeJS.ProcessEnv = process.env, file = profilePath('prod')): void {
  if (stage !== 'prod') return;
  const refuse = (detail: string): never => { throw new Error(`stage=prod is synthesized only by \`npm run deploy:prod\` from infra/deploy/prod.context.json (infra/README.md#production-deploy-profile-and-preflight): ${detail}`); };
  const profile = loadDeployProfile(file, env);
  for (const key of CONTEXT_KEYS) {
    const given = context(key);
    if ((given === undefined ? undefined : String(given)) !== profile.context[key]) refuse(`context ${key} differs from the profile`);
  }
  if (context(PROFILE_MARKER) !== profileDigest(profile)) refuse(`the ${PROFILE_MARKER} marker is missing or stale`);
}

/** `-c key=value` arguments for the CDK CLI, in a stable order. */
export function contextArguments(profile: DeployProfile): string[] {
  return Object.keys(profile.context).sort().flatMap(key => ['-c', `${key}=${profile.context[key]}`]);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const HOME_PATH = /\/(?:home|Users)\/[^/\s"'<>]+/g;

/**
 * Replaces environment-supplied values, then any other e-mail address or home-directory path (an old value still in
 * the deployed template), so saved diffs can be attached to a PR. The one address kept is the DMARC report mailbox the
 * committed profile derives (`<dmarcReportMailbox>@<mailDomain>`): public DNS content the owner approves in the diff.
 */
export function redact(text: string, profile: Pick<DeployProfile, 'redactions'> & { context?: Record<string, string> }, home = os.homedir()): string {
  const named = profile.redactions.reduce((out, { value, placeholder }) => out.split(value).join(placeholder), text);
  const homed = home.length > 1 ? named.split(home.endsWith('/') ? home : `${home}/`).join('<home>/') : named;
  const { dmarcReportMailbox: mailbox, mailDomain } = profile.context ?? {};
  const dmarcReports = mailbox && mailDomain ? `${mailbox}@${mailDomain}`.toLowerCase() : undefined;
  return homed.replace(EMAIL, address => (address.toLowerCase() === dmarcReports ? address : '<redacted e-mail>')).replace(HOME_PATH, '<home>');
}
