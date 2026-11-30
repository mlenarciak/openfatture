import { readFileSync } from 'node:fs';
import { deploymentCustomDomain } from './custom-domain.js';
import { deploymentFeatures, publicDemoFeature } from './features.js';
import { deploymentSdiGateway, deploymentSdiOperator } from './sdi-gateway-config.js';
import { OWNER_GATED_CONTEXT_KEYS, stackRole } from './protected.js';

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
}

const CONTEXT_KEYS = new Set([
  'stage', 'publicDemo', 'multiTenant', 'selfHostedCompanyId', 'domainName', 'hostedZoneId', 'certificateArn',
  'sdiGateway', 'sdiServerCertificateArn', 'sdiTruststoreBucketName', 'sdiTruststoreKey', 'sdiTruststoreVersion',
  'sdiTestPeerSha256', 'sdiProviderContext', 'sdiOperatorTenantId', 'sdiReadinessFile', 'alarmEmail', ...OWNER_GATED_CONTEXT_KEYS,
]);
/** Keys that identify a person or a workstation: only ever supplied through the environment. */
const PRIVATE_KEYS = new Set(['sdiReadinessFile', 'alarmEmail']);

type EnvSource = { variable: string; required: boolean };

export function loadDeployProfile(file: string, env: NodeJS.ProcessEnv = process.env): DeployProfile {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`deploy profile ${file} is not readable JSON`); }
  const fail = (message: string): never => { throw new Error(`deploy profile ${file}: ${message}`); };
  const { account, region, stacks, context = {}, environmentContext = {} } = raw as { account: unknown; region: unknown; stacks: unknown; context?: Record<string, unknown>; environmentContext?: Record<string, EnvSource> };
  for (const key of Object.keys(raw)) if (!['$comment', 'account', 'region', 'stacks', 'context', 'environmentContext'].includes(key)) fail(`unknown field ${key}`);
  if (typeof account !== 'string' || !/^\d{12}$/.test(account)) fail('account must be a 12-digit AWS account ID');
  if (typeof region !== 'string' || !/^[a-z]{2}-[a-z]+-\d$/.test(region)) fail('region must be an AWS Region code');
  const resolved: Record<string, string> = {};
  const redactions: DeployProfile['redactions'] = [];
  for (const [key, value] of Object.entries(context)) {
    if (!CONTEXT_KEYS.has(key)) fail(`unknown context key ${key}`);
    if (PRIVATE_KEYS.has(key)) fail(`${key} must come from environmentContext, never from the committed file`);
    if (typeof value !== 'string' && typeof value !== 'boolean') fail(`${key} must be a string or a boolean`);
    if (typeof value === 'string' && /@|-----BEGIN|PRIVATE KEY/.test(value)) fail(`${key} looks like an e-mail address or key material; supply it through environmentContext`);
    resolved[key] = String(value);
  }
  for (const [key, source] of Object.entries(environmentContext)) {
    if (!CONTEXT_KEYS.has(key) || key in context) fail(`environmentContext.${key} is unknown or also set in context`);
    if (!source || typeof source.variable !== 'string' || !/^OPENFATTURE_[A-Z0-9_]+$/.test(source.variable) || typeof source.required !== 'boolean') fail(`environmentContext.${key} needs {"variable": "OPENFATTURE_…", "required": true|false}`);
    const value = env[source.variable];
    if (value) { resolved[key] = value; redactions.push({ value, placeholder: `<${source.variable}>` }); }
    else if (source.required) fail(`set ${source.variable} (${key}) before running the deploy tooling`);
  }
  const stage = resolved.stage;
  if (stage !== 'dev' && stage !== 'prod') fail('context.stage must be dev or prod');
  // The same parsers the CDK app uses: a profile that would not synthesize fails here, before any AWS call.
  const read = (name: string) => resolved[name];
  deploymentFeatures(read('multiTenant'), read('selfHostedCompanyId'));
  publicDemoFeature(read('publicDemo'));
  deploymentCustomDomain(read('domainName'), read('hostedZoneId'), read('certificateArn'));
  deploymentSdiOperator(read('sdiOperatorTenantId'), read('sdiReadinessFile'));
  const sdiGateway = deploymentSdiGateway(read, region as string, account as string);
  const expected = [`Openfatture-${stage}-Data`, `Openfatture-${stage}-App`, ...(sdiGateway ? [`Openfatture-${stage}-SdiTest`] : [])];
  if (!Array.isArray(stacks) || stacks.some(name => typeof name !== 'string' || !stackRole(name) || !name.startsWith(`Openfatture-${stage}-`))) fail(`stacks must list Openfatture-${stage}-* stacks`);
  for (const name of expected) if (!(stacks as string[]).includes(name)) fail(`stacks must include ${name}`);
  return { stage: stage as 'dev' | 'prod', account: account as string, region: region as string, stacks: stacks as string[], context: resolved, redactions };
}

/** `-c key=value` arguments for the CDK CLI, in a stable order. */
export function contextArguments(profile: DeployProfile): string[] {
  return Object.keys(profile.context).sort().flatMap(key => ['-c', `${key}=${profile.context[key]}`]);
}

/** Replaces environment-supplied values (e-mail address, private paths) so saved diffs can be attached to a PR. */
export function redact(text: string, profile: Pick<DeployProfile, 'redactions'>): string {
  return profile.redactions.reduce((out, { value, placeholder }) => out.split(value).join(placeholder), text);
}
