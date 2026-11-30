/**
 * Offline model of the DataKey log-group condition (ARCH-08): every log group a synthesized template creates or
 * writes to, with CloudFormation-generated names modelled from the stack name, and the resolved key policy.
 * IAM `ArnLike` matching lives in infra/src/log-groups.ts, shared with the deploy gate.
 */
type Resource = { Type: string; Properties?: Record<string, any> };
export type Template = { Resources?: Record<string, Resource> };
export interface Env { account: string; region: string; partition?: string }
/** `arn` is the log-group ARN the key's encryption context would carry (`…:log-group:<name>`, without `:*`). */
export interface LogGroupUse { stack: string; source: string; name: string; arn: string }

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

const isIntrinsic = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === 1 && (Object.keys(value)[0] === 'Ref' || Object.keys(value)[0]!.startsWith('Fn::'));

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
    if (isIntrinsic(value)) {
      const node = value;
      if ('Ref' in node) return pseudo[node.Ref] ?? nameOf(node.Ref);
      if ('Fn::Join' in node) return (node['Fn::Join'][1] as unknown[]).map(resolve).join(node['Fn::Join'][0]);
      if ('Fn::GetAtt' in node && resources[node['Fn::GetAtt'][0]]?.Type === 'AWS::Logs::LogGroup' && node['Fn::GetAtt'][1] === 'Arn') {
        return `arn:${pseudo['AWS::Partition']}:logs:${env.region}:${env.account}:log-group:${nameOf(node['Fn::GetAtt'][0])}:*`;
      }
    }
    throw new Error(`${stack}: cannot resolve ${JSON.stringify(value)} to a log-group name; use a literal or a reference to a log group of the stack`);
  };
  /** Does this value reference a log group: a log-group ARN text, or a Ref/GetAtt of an AWS::Logs::LogGroup? */
  const mentionsLogGroup = (value: unknown): boolean => {
    if (typeof value === 'string') return value.includes(':log-group:');
    if (Array.isArray(value)) return value.some(mentionsLogGroup);
    if (!value || typeof value !== 'object') return false;
    const node = value as Record<string, any>;
    const target = node.Ref ?? (Array.isArray(node['Fn::GetAtt']) ? node['Fn::GetAtt'][0] : undefined);
    return (typeof target === 'string' && resources[target]?.Type === 'AWS::Logs::LogGroup') || Object.values(node).some(mentionsLogGroup);
  };
  /** Resolves every intrinsic inside a value (a key-policy statement, for example). */
  const resolveDeep = (value: unknown): unknown => {
    if (isIntrinsic(value)) return resolve(value);
    if (Array.isArray(value)) return value.map(resolveDeep);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveDeep(item)]));
    return value;
  };
  return { resolve, mentionsLogGroup, resolveDeep };
}

const LOG_GROUP_ARN = /^arn:[^:]+:logs:[^:]*:[^:]*:log-group:/;
/** Properties whose value names a log group, as a name or an ARN (Lambda LoggingConfig, ECS awslogs and ECS Exec, LogRetention, metric and subscription filters, CloudTrail, …). */
const LOG_GROUP_KEYS = new Set(['LogGroup', 'LogGroupName', 'LogGroupArn', 'CloudWatchLogsLogGroupArn', 'CloudWatchLogGroupName', 'awslogs-group']);
/** CodeBuild `LogsConfig.CloudWatchLogs.GroupName`: `GroupName` alone also names IAM groups and security groups. */
const PARENT_LOG_GROUP_KEYS: Partial<Record<string, string>> = { GroupName: 'CloudWatchLogs' };
/** Policy documents name log groups they grant on, not log groups anything writes to. */
const POLICY_KEYS = new Set(['PolicyDocument', 'AssumeRolePolicyDocument', 'KeyPolicy']);

/**
 * Every log group a template creates or writes to: each `AWS::Logs::LogGroup` (explicit or generated name); each
 * log-group property of any other resource; any other property value that is, or resolves to, a log-group ARN
 * (`AccessLogSettings.DestinationArn`, flow-log `LogDestination`, …), outside policy documents; and the implicit
 * `/aws/lambda/<function name>` group of every Lambda function without an explicit `LoggingConfig.LogGroup`.
 */
export function logGroupUses(stack: string, template: Template, env: Env): LogGroupUse[] {
  const { resolve, mentionsLogGroup } = resolver(stack, template, env);
  const uses: LogGroupUse[] = [];
  const add = (source: string, value: string) => {
    if (LOG_GROUP_ARN.test(value)) {
      const arn = value.replace(/:\*$/, '');
      uses.push({ stack, source, name: arn.replace(/^(?:[^:]*:){5}log-group:/, ''), arn });
    } else {
      uses.push({ stack, source, name: value, arn: `arn:${env.partition ?? 'aws'}:logs:${env.region}:${env.account}:log-group:${value}` });
    }
  };
  const scan = (value: unknown, source: string, parent?: string): void => {
    if (Array.isArray(value)) { value.forEach(item => scan(item, source, parent)); return; }
    if (isIntrinsic(value) || typeof value === 'string') {
      if (mentionsLogGroup(value)) { const resolved = resolve(value); if (LOG_GROUP_ARN.test(resolved)) add(source, resolved); }
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (POLICY_KEYS.has(key)) continue;
      if (LOG_GROUP_KEYS.has(key) || (parent !== undefined && PARENT_LOG_GROUP_KEYS[key] === parent)) add(`${source}.${key}`, resolve(item));
      else scan(item, `${source}.${key}`, key);
    }
  };
  for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
    if (resource.Type === 'AWS::Logs::LogGroup') {
      add(logicalId, resource.Properties?.LogGroupName !== undefined ? resolve(resource.Properties.LogGroupName) : generatedName(stack, logicalId, 512));
      continue;
    }
    scan(resource.Properties, logicalId);
    if (resource.Type === 'AWS::Lambda::Function' && resource.Properties?.LoggingConfig?.LogGroup === undefined) {
      const functionName = resource.Properties?.FunctionName !== undefined ? resolve(resource.Properties.FunctionName) : generatedName(stack, logicalId, 64);
      add(`${logicalId} (implicit Lambda group)`, `/aws/lambda/${functionName}`);
    }
  }
  return uses;
}

/**
 * The resolved key policy of a KMS key, and the statements that concern CloudWatch Logs: a `logs.` service
 * principal, a public principal, or a condition that mentions CloudWatch Logs (`kms:ViaService`, the
 * `aws:logs:arn` encryption context). `patterns` are the `kms:EncryptionContext:aws:logs:arn` ArnLike values.
 */
export function dataKeyPolicy(stack: string, template: Template, keyLogicalId: string, env: Env): { statements: any[]; logsStatements: any[]; patterns: string[] } {
  const key = template.Resources?.[keyLogicalId];
  if (key?.Type !== 'AWS::KMS::Key') throw new Error(`${stack}: ${keyLogicalId} is not a KMS key`);
  const statements = resolver(stack, template, env).resolveDeep(key.Properties?.KeyPolicy?.Statement ?? []) as any[];
  const publicPrincipal = (principal: unknown) => principal === '*' || JSON.stringify(principal ?? null).includes('"*"');
  const logsStatements = statements.filter(statement => JSON.stringify(statement.Principal ?? {}).includes('logs.') || publicPrincipal(statement.Principal) || /logs[.:]/.test(JSON.stringify(statement.Condition ?? {})));
  const patterns = logsStatements.flatMap(statement => [statement.Condition?.ArnLike?.['kms:EncryptionContext:aws:logs:arn'] ?? []].flat() as string[]);
  return { statements, logsStatements, patterns };
}
