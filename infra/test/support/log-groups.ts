/**
 * Offline model of the DataKey log-group condition (ARCH-08): IAM `ArnLike` matching and every log group a
 * synthesized template creates or writes to, with CloudFormation-generated names modelled from the stack name.
 */
type Resource = { Type: string; Properties?: Record<string, any> };
export type Template = { Resources?: Record<string, Resource> };
export interface Env { account: string; region: string; partition?: string }
export interface LogGroupUse { stack: string; source: string; name: string }

/** Wildcard part of a generated name: CloudFormation appends a random suffix (`-kjNo3gjk5zU1` in production). */
const SUFFIX = 'GENERATED1234';

/**
 * The physical name CloudFormation generates: `<stack>-<logical ID>-<random>`. When that is too long it shortens
 * the logical ID and keeps the stack name (production: `Openfatture-prod-SdiTest-CustomVpcRestrictDefaultS…`).
 */
export function generatedName(stack: string, logicalId: string, maxLength: number): string {
  const room = Math.max(0, maxLength - stack.length - SUFFIX.length - 2);
  return `${stack}-${logicalId.slice(0, room)}-${SUFFIX}`;
}

const glob = (part: string) => new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's');
const arnParts = (value: string) => { const parts = value.split(':'); return parts.length < 6 ? undefined : [...parts.slice(0, 5), parts.slice(5).join(':')]; };

/** IAM `ArnLike`: each of the six colon-delimited parts matches separately, case-sensitively, with `*` and `?`. */
export function arnLike(pattern: string, arn: string): boolean {
  const want = arnParts(pattern), got = arnParts(arn);
  return !!want && !!got && want.every((part, index) => glob(part).test(got[index]!));
}

/** Resolves the intrinsic functions a log-group name or ARN is built from; anything else throws. */
function resolver(stack: string, template: Template, env: Env) {
  const resources = template.Resources ?? {};
  const pseudo: Record<string, string> = { 'AWS::Partition': env.partition ?? 'aws', 'AWS::Region': env.region, 'AWS::AccountId': env.account, 'AWS::URLSuffix': 'amazonaws.com' };
  const nameOf = (logicalId: string): string => {
    const resource = resources[logicalId];
    if (resource?.Type === 'AWS::Logs::LogGroup') return resource.Properties?.LogGroupName !== undefined ? resolve(resource.Properties.LogGroupName) : generatedName(stack, logicalId, 512);
    if (resource?.Type === 'AWS::Lambda::Function') return resource.Properties?.FunctionName !== undefined ? resolve(resource.Properties.FunctionName) : generatedName(stack, logicalId, 64);
    throw new Error(`${stack}: cannot resolve Ref ${logicalId} (${resource?.Type ?? 'not in the template'}) to a log-group name`);
  };
  const resolve = (value: unknown): string => {
    if (typeof value === 'string') return value;
    const node = value as Record<string, any>;
    if (node && typeof node === 'object' && !Array.isArray(node) && Object.keys(node).length === 1) {
      if ('Ref' in node) return pseudo[node.Ref] ?? nameOf(node.Ref);
      if ('Fn::Join' in node) return (node['Fn::Join'][1] as unknown[]).map(resolve).join(node['Fn::Join'][0]);
      if ('Fn::GetAtt' in node && resources[node['Fn::GetAtt'][0]]?.Type === 'AWS::Logs::LogGroup' && node['Fn::GetAtt'][1] === 'Arn') {
        return `arn:${pseudo['AWS::Partition']}:logs:${env.region}:${env.account}:log-group:${nameOf(node['Fn::GetAtt'][0])}:*`;
      }
    }
    throw new Error(`${stack}: cannot resolve ${JSON.stringify(value)} to a log-group name; use a literal or a reference to a log group of the stack`);
  };
  return resolve;
}

/** A log-group name from either a name or a log-group ARN (`…:log-group:<name>` or `…:log-group:<name>:*`). */
const groupName = (value: string) => (value.startsWith('arn:') ? value.replace(/^(?:[^:]*:){5}log-group:/, '').replace(/:\*$/, '') : value);
/** Properties that name a log group a resource writes to (Lambda LoggingConfig, ECS awslogs, LogRetention, flow logs, …). */
const LOG_GROUP_KEYS = new Set(['LogGroup', 'LogGroupName', 'LogGroupArn', 'CloudWatchLogsLogGroupArn', 'awslogs-group']);

/**
 * Every log group a template creates or writes to: each `AWS::Logs::LogGroup` (explicit or generated name), each
 * log-group property of any other resource, and the implicit `/aws/lambda/<function name>` group of every Lambda
 * function without an explicit `LoggingConfig.LogGroup`.
 */
export function logGroupUses(stack: string, template: Template, env: Env): LogGroupUse[] {
  const resolve = resolver(stack, template, env);
  const uses: LogGroupUse[] = [];
  const scan = (value: unknown, source: string): void => {
    if (Array.isArray(value)) { value.forEach(item => scan(item, source)); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (LOG_GROUP_KEYS.has(key)) uses.push({ stack, source: `${source}.${key}`, name: groupName(resolve(item)) });
      else scan(item, source);
    }
  };
  for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
    if (resource.Type === 'AWS::Logs::LogGroup') {
      uses.push({ stack, source: logicalId, name: resource.Properties?.LogGroupName !== undefined ? resolve(resource.Properties.LogGroupName) : generatedName(stack, logicalId, 512) });
      continue;
    }
    scan(resource.Properties, logicalId);
    if (resource.Type === 'AWS::Lambda::Function' && resource.Properties?.LoggingConfig?.LogGroup === undefined) {
      const functionName = resource.Properties?.FunctionName !== undefined ? resolve(resource.Properties.FunctionName) : generatedName(stack, logicalId, 64);
      uses.push({ stack, source: `${logicalId} (implicit Lambda group)`, name: `/aws/lambda/${functionName}` });
    }
  }
  return uses;
}

/** The `kms:EncryptionContext:aws:logs:arn` patterns of the CloudWatch Logs statements in a key policy, resolved. */
export function logsKeyPolicyPatterns(stack: string, template: Template, keyLogicalId: string, env: Env): { patterns: string[]; statements: any[] } {
  const key = template.Resources?.[keyLogicalId];
  if (key?.Type !== 'AWS::KMS::Key') throw new Error(`${stack}: ${keyLogicalId} is not a KMS key`);
  const resolve = resolver(stack, template, env);
  const statements = (key.Properties?.KeyPolicy?.Statement ?? []).filter((statement: any) => JSON.stringify(statement.Principal ?? {}).includes('logs.'));
  const patterns = statements.flatMap((statement: any) => [statement.Condition?.ArnLike?.['kms:EncryptionContext:aws:logs:arn'] ?? []].flat().map(resolve));
  return { patterns, statements };
}
