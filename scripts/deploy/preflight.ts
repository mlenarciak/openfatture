import { frozenEntry, GATED_CONTEXT_METADATA, PROTECTED_RESOURCES, protectedEntry, stackRole, underConstruct, type ProtectedResource } from '../../infra/src/protected.js';
import { importedExports } from '../../infra/src/stack-graph.js';

/**
 * The deploy preflight guard (plan §8.0, ROAD-04). It compares each deployed template with the synthesized
 * one, cross-checks the saved `cdk diff`, and classifies every change:
 * - blocked: never deployable (protected resource replaced or deleted, frozen resource changed, export in use removed, Cognito
 *   immutable, key schema, GSI rules, a TTL change with any other change of its stack (or of its Conditions, Mappings,
 *   Parameters or Transform, or with a macro in it), non-literal TTL or stream view settings, termination protection off,
 *   cross-stack cycle, undeployed or pending dependency of a --stacks plan, context drift);
 * - domain: the domain context changes (needs the owner and an explicit --allow-domain-change);
 * - owner: Data, Identity, SdiTest, DNS, Cognito, custom-resource, privileged IAM, protected-data grant, external
 *   bucket configuration, fiscal-credential (any Secrets Manager resource) or gated-context change (needs --owner-approved <sha>).
 * Anything else is an App-only diff, which an agent may deploy after the saved diff is reviewed.
 */
export interface CfnResource { Type: string; Properties?: Record<string, any>; DeletionPolicy?: string; UpdateReplacePolicy?: string; Metadata?: Record<string, unknown>; [key: string]: unknown }
export interface CfnTemplate { Resources?: Record<string, CfnResource>; Outputs?: Record<string, { Value?: unknown; Export?: { Name?: unknown } }>; Metadata?: Record<string, any>; [section: string]: unknown }
export interface StackState {
  name: string; before: CfnTemplate | null; after: CfnTemplate | null;
  /** `EnableTerminationProtection` of the deployed stack and `terminationProtection` of the assembly artifact. */
  terminationProtection?: { before: boolean; after: boolean };
}
export interface PreflightInput {
  stacks: StackState[];
  /** The saved `cdk diff` text; its replacement and destroy markers are enforced too. */
  diffText?: string;
  /** Export name → importing stacks reported by CloudFormation ListImports. */
  importers?: Record<string, string[]>;
  /** From infra/src/stack-graph.ts on the synthesized assembly. */
  dependencyProblems?: string[];
  /** The profile's domainName: the App distribution must keep serving it. */
  domainName?: string;
  /** Owner-gated context values in the profile; each must be recorded in a template. */
  gatedContext?: Record<string, string>;
  /** A --stacks plan: the stacks the selection depends on but leaves out (deployed and synthesized templates). */
  dependencies?: StackState[];
}
export type Severity = 'blocked' | 'domain' | 'owner';
export interface Finding { severity: Severity; rule: string; stack: string; logicalId?: string; message: string }
/** What an updated key policy lets CloudWatch Logs encrypt: every log group, or the `aws:logs:arn` patterns as synthesized. */
export interface KeyLogGroups { logicalId: string; admits: 'all' | unknown[] }
export type Gate = { kind: 'ses-verified'; stack: string; identities: string[] } | { kind: 'indexes-active'; stack: string; tables: string[] }
  | { kind: 'key-log-groups'; stack: string; keys: KeyLogGroups[] }
  /** A REST API stage starts writing access logs: the Region's API Gateway account needs its CloudWatch Logs role. */
  | { kind: 'apigateway-logging-role'; stack: string };
export interface PreflightReport {
  changedStacks: string[]; appOnly: boolean; findings: Finding[]; gates: Gate[];
  /** Plan-time advice that does not block, such as a deployed SdI TEST pin past its notAfter. */
  notices?: string[];
}

/** Property changes that make CloudFormation replace these types (the subset that matters for stateful resources). */
const REPLACEMENT_PROPERTIES: Record<string, string[]> = {
  'AWS::DynamoDB::Table': ['TableName', 'KeySchema'],
  'AWS::S3::Bucket': ['BucketName'],
  'AWS::SQS::Queue': ['QueueName', 'FifoQueue'],
  'AWS::KMS::Key': ['KeySpec', 'KeyUsage', 'MultiRegion'],
  'AWS::Cognito::UserPool': ['UsernameAttributes', 'AliasAttributes', 'UsernameConfiguration', 'Schema'],
  'AWS::SES::EmailIdentity': ['EmailIdentity'],
  'AWS::SecretsManager::Secret': ['Name'],
};
/**
 * The properties that give a secret a new value: CloudFormation updates it in place, with a new version, so the
 * replacement check does not see it. For a protected secret (the consent IP key) a new value is as bad as a new
 * resource: whatever it keyed can no longer be checked.
 */
const SECRET_VALUE_PROPERTIES = ['GenerateSecretString', 'SecretString'];
/** The SecretId shapes CDK emits for a secret of the same stack: its Ref, a GetAtt, and its name split out of the ARN. */
const secretShapes = (id: string): unknown[] => [
  { Ref: id }, { 'Fn::GetAtt': [id, 'Id'] },
  { 'Fn::Join': ['-', [{ 'Fn::Select': [0, { 'Fn::Split': ['-', { 'Fn::Select': [6, { 'Fn::Split': [':', { Ref: id }] }] }] }] }]] },
];
/** Resources that write a secret's value from outside it: a rotation schedule, a target attachment. */
const SECRET_WRITERS = ['AWS::SecretsManager::RotationSchedule', 'AWS::SecretsManager::SecretTargetAttachment'];
/** Settings that cannot change on an existing Cognito resource; the diff engine does not always flag them. */
const COGNITO_IMMUTABLE: Record<string, string[]> = {
  'AWS::Cognito::UserPool': ['UsernameAttributes', 'AliasAttributes', 'UsernameConfiguration', 'Schema'],
  'AWS::Cognito::UserPoolClient': ['GenerateSecret', 'UserPoolId'],
  'AWS::Cognito::UserPoolDomain': ['Domain', 'UserPoolId'],
};
/** Template surfaces that carry the domain context (R9: a dropped flag reverts them to the cloudfront.net host). */
const DOMAIN_SURFACES: Record<string, string[]> = {
  'AWS::CloudFront::Distribution': ['DistributionConfig.Aliases', 'DistributionConfig.ViewerCertificate'],
  'AWS::Cognito::UserPoolClient': ['CallbackURLs', 'LogoutURLs', 'DefaultRedirectURI'],
  'AWS::ApiGatewayV2::Api': ['CorsConfiguration.AllowOrigins'],
  'AWS::ApiGateway::DomainName': ['DomainName', 'RegionalCertificateArn', 'CertificateArn'],
  'AWS::ApiGatewayV2::DomainName': ['DomainName', 'DomainNameConfigurations'],
  'AWS::Lambda::Function': ['Environment.Variables.CORS_ORIGINS'],
  // Workspace admits presigned POST uploads from https://<domainName> only (PR-11).
  'AWS::S3::Bucket': ['CorsConfiguration'],
};
const DNS_TYPES = new Set(['AWS::Route53::RecordSet', 'AWS::Route53::RecordSetGroup', 'AWS::Route53::HostedZone']);
const IGNORED_TYPES = new Set(['AWS::CDK::Metadata']);
/**
 * Actions an App-only diff may newly grant (data plane of the imported Data resources). Any other action of these
 * services, any action of the control-plane services below, `*`, a service wildcard or an Allow with NotAction
 * changes Cognito settings, Data resources, DNS or IAM indirectly, so it needs the owner (plan §8.0).
 */
const DATA_PLANE: Record<string, string[]> = {
  dynamodb: ['BatchGetItem', 'BatchWriteItem', 'ConditionCheckItem', 'DeleteItem', 'DescribeTable', 'DescribeStream', 'DescribeTimeToLive', 'GetItem', 'GetRecords', 'GetShardIterator', 'ListStreams', 'PartiQL*', 'PutItem', 'Query', 'Scan', 'UpdateItem'],
  kms: ['Decrypt', 'DescribeKey', 'Encrypt', 'GenerateDataKey*', 'ReEncrypt*'],
  s3: ['Abort*', 'DeleteObject*', 'GetBucket*', 'GetObject*', 'List*', 'PutObject', 'PutObjectLegalHold', 'PutObjectRetention', 'PutObjectTagging', 'PutObjectVersionTagging'],
  ses: ['SendBulkEmail', 'SendEmail', 'SendRawEmail', 'SendTemplatedEmail'],
  sts: ['GetCallerIdentity'],
};
// Secrets Manager holds the fiscal-credential secrets of deploy rule 4 (session cookie key, Aruba credentials): any grant on it needs the owner (PR-19).
const CONTROL_PLANE = new Set(['cloudformation', 'cognito-identity', 'cognito-idp', 'iam', 'organizations', 'route53', 'route53domains', 'secretsmanager', ...Object.keys(DATA_PLANE)]);
/** Managed policies a new Lambda role may attach without the owner: exactly these ARNs, in any partition (PR-19: anchored, so an `Fn::If` or `Fn::Select` that merely ends with one is not routine). */
const ROUTINE_MANAGED_POLICY = /^arn:(?:aws[a-z-]*|\u0001):iam::aws:policy\/service-role\/AWSLambda(?:Basic|VPCAccess)ExecutionRole$/;
const routineManagedPolicy = (arn: unknown) => ROUTINE_MANAGED_POLICY.test(builtText(arn));
/** Custom resources run arbitrary handler code at deploy time; only the web asset deployment is routine. */
const ROUTINE_CUSTOM_RESOURCES = new Set(['Custom::CDKBucketDeployment']);
const RESOURCE_FIELDS = ['Type', 'Properties', 'DeletionPolicy', 'UpdateReplacePolicy', 'Condition', 'DependsOn'];
/** Template sections that can change resources without changing their text. */
const SECTIONS_OF_RESOURCES = ['Conditions', 'Mappings', 'Parameters', 'Transform'];
/** True when a value holds the key `name` anywhere, however deep. */
const holdsKey = (value: unknown, name: string): boolean => !!value && typeof value === 'object'
  && (Array.isArray(value) ? value.some(inner => holdsKey(inner, name)) : Object.entries(value).some(([key, inner]) => key === name || holdsKey(inner, name)));
/** True when a value holds a CloudFormation intrinsic (`Ref`, `Fn::*`, by its keys) or a dynamic reference (`{{resolve:…}}`). */
const holdsIntrinsic = (value: unknown): boolean => typeof value === 'string' ? value.includes('{{resolve:') : !!value && typeof value === 'object'
  && (Array.isArray(value) ? value.some(holdsIntrinsic) : Object.entries(value).some(([name, inner]) => name === 'Ref' || name.startsWith('Fn::') || holdsIntrinsic(inner)));
/** A table's TTL or stream view settings computed by an intrinsic (a stream resource policy may use them freely), or a
 * table a macro rewrites (`Fn::Transform` on the resource or in its properties). */
const streamOrTtlIntrinsic = (resource: CfnResource) => {
  const stream = resource.Properties?.StreamSpecification;
  const view = stream && typeof stream === 'object' && !Array.isArray(stream) ? { ...stream, ResourcePolicy: undefined } : stream;
  return Object.hasOwn(resource, 'Fn::Transform') || Object.hasOwn(resource.Properties ?? {}, 'Fn::Transform') || holdsIntrinsic(resource.Properties?.TimeToLiveSpecification) || holdsIntrinsic(view);
};
/**
 * Resources that configure the S3 bucket they name, and where they name it. S3 keeps one policy and one notification
 * configuration per bucket, so a second one, declared anywhere, replaces the first (PR-11 review).
 */
const BUCKET_CONFIG: Record<string, (properties: Record<string, any>) => unknown[]> = {
  'AWS::S3::BucketPolicy': properties => [properties.Bucket],
  'AWS::S3::AccessPoint': properties => [properties.Bucket],
  'AWS::S3::MultiRegionAccessPoint': properties => list(properties.Regions).map((region: any) => region?.Bucket),
  'AWS::S3ObjectLambda::AccessPoint': properties => [properties.ObjectLambdaConfiguration?.SupportingAccessPoint],
  'Custom::S3BucketNotifications': properties => [properties.BucketName],
};
const TEMPLATE_SECTIONS = ['Outputs', 'Conditions', 'Mappings', 'Transform', 'Description', 'Metadata'];

const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item);
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const LOGS_CONTEXT = 'kms:EncryptionContext:aws:logs:arn';

/**
 * Which log groups a key policy lets CloudWatch Logs use the key for (ADR-0027): the union of the
 * `kms:EncryptionContext:aws:logs:arn` values of its Allow statements for a `logs.` service principal or a public
 * principal, or `all` when such a statement does not narrow that context. No such statement admits none.
 */
export function logsAdmission(keyPolicy: unknown): KeyLogGroups['admits'] {
  const statements = [(keyPolicy as { Statement?: unknown } | undefined)?.Statement ?? []].flat() as Array<Record<string, any>>;
  const patterns: unknown[] = [];
  for (const statement of statements) {
    const principal = JSON.stringify(statement?.Principal ?? null);
    if (statement?.Effect !== 'Allow' || !(statement.Principal === '*' || principal.includes('"*"') || principal.includes('logs.'))) continue;
    const values = ['ArnLike', 'ArnEquals', 'StringLike', 'StringEquals'].map(operator => statement.Condition?.[operator]?.[LOGS_CONTEXT]).filter(value => value !== undefined);
    if (!values.length) return 'all';
    patterns.push(...values.flat());
  }
  return patterns;
}
const at = (value: any, path: string) => path.split('.').reduce((item, key) => item?.[key], value);
const resourcesOf = (template: CfnTemplate | null) => Object.fromEntries(Object.entries(template?.Resources ?? {}).filter(([, resource]) => !IGNORED_TYPES.has(resource.Type)));

const exportsOf = (template: CfnTemplate | null) => new Map(Object.values(template?.Outputs ?? {}).filter(output => output.Export).map(output => [typeof output.Export!.Name === 'string' ? output.Export!.Name : canonical(output.Export!.Name), canonical(output.Value)]));
const indexesOf = (table: CfnResource) => new Map<string, any>((table.Properties?.GlobalSecondaryIndexes ?? []).map((index: any) => [index.IndexName, index]));
/**
 * Deletion policies that keep a created resource. `RetainExceptOnCreate` differs from `Retain` only when the stack
 * operation that created the resource rolls back: CloudFormation then deletes the new, unused resource instead of
 * orphaning it under a name that blocks every retry (AlreadyExists).
 */
export const retains = (policy: unknown) => policy === 'Retain' || policy === 'RetainExceptOnCreate';
const list = (value: unknown): unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
/** A resource without its tags: a stack-wide tag change does not unfreeze anything. */
const untagged = (resource: CfnResource): CfnResource => {
  const { Tags: _tags, ...properties } = resource.Properties ?? {};
  return { ...resource, Properties: resource.Properties && properties };
};

/** IAM glob match (`*` and `?`), case-insensitive like action names. */
export function globMatches(pattern: string, value: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source}$`, 'i').test(value);
}

/** True when an IAM action pattern can grant something outside the data-plane allowlist of a control-plane service. */
export function controlPlaneAction(action: string): boolean {
  if (action === '*') return true;
  const [service = '', name = ''] = action.toLowerCase().split(':');
  if (/[*?]/.test(service)) return true;
  if (!CONTROL_PLANE.has(service)) return false;
  return !(DATA_PLANE[service] ?? []).some(allowed => {
    const pattern = allowed.toLowerCase();
    return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
  });
}

/**
 * Privileged grants carried by a resource: Allow statements (identity or resource policies, anywhere in its
 * properties) with a control-plane action, NotAction, a non-routine managed policy, or a role trust that is not a
 * service principal. Each grant is a canonical string, so a changed resource, principal or condition counts too.
 */
export function privilegedGrants(resource: CfnResource | undefined): Set<string> {
  const grants = new Set<string>();
  const statements = (value: unknown, trust = false): void => {
    if (Array.isArray(value)) { for (const item of value) statements(item, trust); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'AssumeRolePolicyDocument') statements(item, true);
      else if (key === 'Statement') {
        for (const statement of list(item) as Array<Record<string, unknown>>) {
          if (!statement || statement.Effect !== 'Allow') continue;
          const scope = { Resource: statement.Resource, NotResource: statement.NotResource, Principal: statement.Principal, NotPrincipal: statement.NotPrincipal, Condition: statement.Condition };
          if (trust) {
            if (!servicesOnly(statement.Principal)) grants.add(`trust ${canonical(scope)}`);
            continue;
          }
          // A resource policy (it names a principal) that admits anything but AWS services: another account, a user, `*`.
          // Keyed by principal, resource and condition, so narrowing its actions is not a new grant.
          if (statement.NotPrincipal !== undefined || (statement.Principal !== undefined && !servicesOnly(statement.Principal))) grants.add(`principal ${canonical(scope)}`);
          if (statement.NotAction !== undefined) grants.add(`NotAction ${canonical(statement.NotAction)} ${canonical(scope)}`);
          else for (const action of list(statement.Action)) if (typeof action !== 'string' || controlPlaneAction(action)) grants.add(`${typeof action === 'string' ? action : canonical(action)} ${canonical(scope)}`);
        }
      } else statements(item, trust);
    }
  };
  statements(resource?.Properties);
  for (const arn of list(resource?.Properties?.ManagedPolicyArns)) if (!routineManagedPolicy(arn)) grants.add(`managed policy ${canonical(arn)}`);
  return grants;
}

/**
 * SEC-12: the fatturapa worker parses untrusted files, so its role holds no data permission. Any Allow on it beyond
 * its own logs and X-Ray needs the owner, and so does any grant that lets something other than the API's role invoke
 * or change the worker (a policy statement on it or on `*`, or a resource-based permission). The rule fails closed:
 * a value it cannot resolve (an intrinsic other than a plain Ref or GetAtt, a physical name) may be the worker.
 */
const ISOLATED_ROLE = /^FatturapaWorker(?:Service)?Role[0-9A-F]{8}$/;
const ISOLATED_FUNCTION = /^FatturapaWorker[0-9A-F]{8}$/;
const ISOLATED_LOGS = /^FatturapaWorkerLogs[0-9A-F]{8}$/;
/** The worker's constructs by any name: a physical name or a `Fn::Sub` keeps the logical ID. */
const WORKER_TEXT = /FatturapaWorker/i;
const WORKER_INVOKER = /^ApiServiceRole[0-9A-F]{8}$/;
const ISOLATED_ROUTINE = new Set(['logs:createlogstream', 'logs:putlogevents', 'xray:puttracesegments', 'xray:puttelemetryrecords']);
/** Lambda resources that expose or wrap a function: on the worker, each is a way in. */
const LAMBDA_EXPOSURES = new Set(['AWS::Lambda::Permission', 'AWS::Lambda::Url', 'AWS::Lambda::Alias', 'AWS::Lambda::Version', 'AWS::Lambda::EventSourceMapping', 'AWS::Lambda::EventInvokeConfig']);
/** Environment variables that load code into a function without a layer. */
const CODE_LOADERS = ['NODE_OPTIONS', 'AWS_LAMBDA_EXEC_WRAPPER'];
const PSEUDO: Readonly<Record<string, string>> = { 'AWS::Partition': 'aws', 'AWS::Region': 'region', 'AWS::AccountId': '000000000000', 'AWS::URLSuffix': 'amazonaws.com' };

const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const intrinsic = (value: unknown) => plainObject(value) && Object.keys(value).some(key => key === 'Ref' || key.startsWith('Fn::'));
/** The logical ID a value names exactly: `{Ref}`, `{Fn::GetAtt}`, or the `${Arn}:*` qualifier join CDK writes. */
const exactRef = (value: unknown): string | undefined => {
  if (!plainObject(value) || Object.keys(value).length !== 1) return undefined;
  if (typeof value.Ref === 'string') return value.Ref;
  const getAtt = value['Fn::GetAtt'];
  if (Array.isArray(getAtt) && typeof getAtt[0] === 'string') return getAtt[0];
  if (typeof getAtt === 'string') return getAtt.split('.')[0];
  const join = value['Fn::Join'];
  if (Array.isArray(join) && join[0] === '' && Array.isArray(join[1]) && join[1].length === 2 && join[1][1] === ':*') return exactRef(join[1][0]);
  return undefined;
};
/** Another stack's export: App imports from Data and Identity, which cannot name the App worker. */
const imported = (value: unknown) => plainObject(value) && Object.keys(value).length === 1 && typeof value['Fn::ImportValue'] === 'string';
/** True when any string in the value names the worker's constructs. */
const mentionsWorker = (value: unknown, names: readonly string[] = []): boolean => (typeof value === 'string' ? WORKER_TEXT.test(value) || names.some(name => value.includes(name))
  : Array.isArray(value) ? value.some(item => mentionsWorker(item, names)) : plainObject(value) && Object.values(value).some(item => mentionsWorker(item, names)));
/** The worker's and its role's fixed physical names, if a template gives them: a literal with one names the worker. */
const physicalNames = (resources: Readonly<Record<string, CfnResource>> = {}) => Object.entries(resources).flatMap(([id, resource]) => {
  const name = ISOLATED_FUNCTION.test(id) ? resource.Properties?.FunctionName : ISOLATED_ROLE.test(id) ? resource.Properties?.RoleName : undefined;
  return typeof name === 'string' && name.length > 0 ? [name] : [];
});
/** The literal text of a value, pseudo parameters included; undefined when another intrinsic leaves it open. */
const resolvedText = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (!plainObject(value)) return undefined;
  if (typeof value.Ref === 'string') return PSEUDO[value.Ref];
  if (typeof value['Fn::Sub'] === 'string') {
    const text = value['Fn::Sub'].replace(/\$\{(AWS::[A-Za-z]+)\}/g, (whole, name: string) => PSEUDO[name] ?? whole);
    return text.includes('${') ? undefined : text;
  }
  const join = value['Fn::Join'];
  if (Array.isArray(join) && typeof join[0] === 'string' && Array.isArray(join[1])) {
    const parts = join[1].map(resolvedText);
    return parts.every(part => part !== undefined) ? parts.join(join[0]) : undefined;
  }
  return undefined;
};
/** True when a logical ID is the worker, or an alias or version of it (whatever its name). */
type WorkerRef = (ref: string) => boolean;
const workerRefIn = (resources?: Readonly<Record<string, CfnResource>>, names: readonly string[] = []): WorkerRef => {
  const seen = new Set<string>();
  const isWorker: WorkerRef = ref => {
    if (WORKER_TEXT.test(ref)) return true;
    if (!resources) return false;
    // A Ref to no resource is a parameter, which may hold any name; a cycle is unresolved too.
    const target = resources[ref];
    if (!target) return !ref.startsWith('AWS::');
    if (seen.has(ref)) return true;
    seen.add(ref);
    try {
      if (target.Type === 'AWS::Lambda::Function' || target.Type === 'AWS::IAM::Role') return false;
      if (target.Type === 'AWS::Lambda::Alias' || target.Type === 'AWS::Lambda::Version') return mayBeWorker(target.Properties?.FunctionName, isWorker, names);
      if (target.Type === 'AWS::Lambda::Url') return mayBeWorker(target.Properties?.TargetFunctionArn, isWorker, names);
      // Any other resource (an SSM parameter's value, a custom resource's output) may hold the worker's ARN or name.
      return true;
    } finally {
      seen.delete(ref);
    }
  };
  return isWorker;
};
/** True when a logical ID may be the worker's role: it is, or it is not a role of this template (a parameter, an output). */
const workerRoleRefIn = (resources?: Readonly<Record<string, CfnResource>>) => (ref: string): boolean => {
  if (ISOLATED_ROLE.test(ref) || WORKER_TEXT.test(ref)) return true;
  if (!resources) return false;
  const target = resources[ref];
  return target ? target.Type !== 'AWS::IAM::Role' : !ref.startsWith('AWS::');
};
/** A Lambda `Resource` element that may be the worker: it names it, has a wildcard, or cannot be resolved. */
const coversWorker = (element: unknown, isWorker: WorkerRef, names: readonly string[] = []): boolean => {
  const ref = exactRef(element);
  if (ref !== undefined) return isWorker(ref);
  if (mentionsWorker(element, names)) return true;
  if (imported(element)) return false;
  const text = resolvedText(element);
  if (text === undefined || text === '*') return true;
  const arn = /^arn:[^:]*:([^:]*):(.*)$/.exec(text);
  return !arn || /[*?]/.test(arn[1]!) || (arn[1] === 'lambda' && /[*?]/.test(arn[2]!));
};
/** A role element of a policy that may be the worker's: it names it, or cannot be resolved to another role. */
const mayBeWorkerRole = (role: unknown, isWorkerRole: (ref: string) => boolean = ref => ISOLATED_ROLE.test(ref), names: readonly string[] = []) => {
  const ref = exactRef(role);
  return ref !== undefined ? isWorkerRole(ref) : mentionsWorker(role, names) || (typeof role !== 'string' && !imported(role));
};
/** The worker's own properties: any other (a fixed name, a VPC, a file system, a layer) needs the owner. */
const WORKER_PROPERTIES = new Set(['Architectures', 'Code', 'Description', 'EphemeralStorage', 'Environment', 'Handler', 'LoggingConfig', 'MemorySize', 'PackageType', 'RecursiveLoop', 'ReservedConcurrentExecutions', 'Role', 'Runtime', 'RuntimeManagementConfig', 'Tags', 'Timeout', 'TracingConfig']);
const WORKER_ROLE_PROPERTIES = new Set(['AssumeRolePolicyDocument', 'Description', 'ManagedPolicyArns', 'MaxSessionDuration', 'Policies', 'Tags']);
/** Template parts the preflight cannot read: a nested stack, a SAM or macro transform. */
const OPAQUE_TYPES = /^(?:AWS::CloudFormation::Stack|AWS::Serverless::.*|AWS::CloudFormation::Macro)$/;
/** A function value (`FunctionName`, `TargetFunctionArn`) that may be the worker. */
function mayBeWorker(value: unknown, isWorker: WorkerRef, names: readonly string[] = []): boolean {
  const ref = exactRef(value);
  return ref !== undefined ? isWorker(ref) : mentionsWorker(value, names) || (typeof value !== 'string' && !imported(value));
}

/** The grants a resource gives to, or on, the isolated worker, as canonical strings (`isolated-role`). */
export function isolationGrants(id: string, resource: CfnResource | undefined, resources?: Readonly<Record<string, CfnResource>>): Set<string> {
  const grants = new Set<string>();
  const names = physicalNames(resources);
  const isWorker = workerRefIn(resources, names);
  const isWorkerRole = workerRoleRefIn(resources);
  const properties = resource?.Properties ?? {};
  const type = resource?.Type;
  // Policies by kind; Users and Groups are principals too, never the API's role.
  const documents: Array<{ document: unknown; roles: unknown; others: unknown }> = type === 'AWS::IAM::Role'
    ? (Array.isArray(properties.Policies) || properties.Policies === undefined ? list(properties.Policies) : [properties.Policies]).map((policy: unknown) => ({ document: plainObject(policy) && !intrinsic(policy) ? policy.PolicyDocument : policy, roles: [{ Ref: id }], others: undefined }))
    : type === 'AWS::IAM::Policy' || type === 'AWS::IAM::ManagedPolicy' ? [{ document: properties.PolicyDocument, roles: properties.Roles, others: [...list(properties.Users), ...list(properties.Groups)] }]
      : type === 'AWS::IAM::RolePolicy' ? [{ document: properties.PolicyDocument, roles: [properties.RoleName], others: undefined }]
        : type === 'AWS::IAM::UserPolicy' || type === 'AWS::IAM::GroupPolicy' ? [{ document: properties.PolicyDocument, roles: [], others: [properties.UserName ?? properties.GroupName] }] : [];
  for (const { document, roles, others } of documents) {
    const roleList = roles === undefined ? [] : Array.isArray(roles) ? roles : [roles];
    const isolated = roleList.some(role => mayBeWorkerRole(role, isWorkerRole, names));
    const invoker = !isolated && roleList.length > 0 && list(others).length === 0 && roleList.every(role => WORKER_INVOKER.test(exactRef(role) ?? ''));
    // A document, statement list, statement or effect built from intrinsics may grant anything: fail closed.
    const statementList = plainObject(document) && !intrinsic(document) ? document.Statement : undefined;
    if (!plainObject(document) || intrinsic(document) || intrinsic(statementList) || !(Array.isArray(statementList) || plainObject(statementList))) {
      grants.add(`unreadable policy ${canonical(document)} for ${canonical(roles)}`);
      continue;
    }
    for (const statement of list(statementList)) {
      if (!plainObject(statement) || intrinsic(statement) || (statement.Effect !== 'Allow' && statement.Effect !== 'Deny')) { grants.add(`unreadable statement ${canonical(statement)} for ${canonical(roles)}`); continue; }
      if (statement.Effect !== 'Allow') continue;
      const scope = canonical({ Resource: statement.Resource, NotResource: statement.NotResource, Condition: statement.Condition });
      if (statement.NotAction !== undefined) { if (isolated) grants.add(`NotAction ${canonical(statement.NotAction)} ${scope}`); continue; }
      const resources = list(statement.Resource);
      for (const action of list(statement.Action).map(item => (typeof item === 'string' ? item : '*'))) {
        const name = action.toLowerCase();
        // Its own logs are routine only on its own log group (a logs grant on `*` writes to every group).
        const ownLogs = name.startsWith('logs:') && resources.length > 0 && resources.every(element => ISOLATED_LOGS.test(exactRef(element) ?? ''));
        const routine = ISOLATED_ROUTINE.has(name) && (name.startsWith('xray:') || ownLogs);
        if (isolated && !routine) grants.add(`worker role: ${action} ${scope}`);
        const lambda = globMatches(name.split(':')[0]!, 'lambda') || action === '*';
        const onWorker = statement.NotResource !== undefined || resources.some(element => coversWorker(element, isWorker, names));
        const routineInvoke = invoker && name === 'lambda:invokefunction' && statement.NotResource === undefined && resources.length > 0 && resources.every(element => ISOLATED_FUNCTION.test(exactRef(element) ?? ''));
        if (!isolated && lambda && onWorker && !routineInvoke) grants.add(`${action} on the worker ${scope} for ${canonical({ roles, others })}`);
      }
    }
  }
  if (type === 'AWS::IAM::Role' && ISOLATED_ROLE.test(id)) {
    for (const arn of list(properties.ManagedPolicyArns)) grants.add(`worker role: managed policy ${canonical(arn)}`);
    for (const key of Object.keys(properties)) if (!WORKER_ROLE_PROPERTIES.has(key)) grants.add(`worker role: ${key} ${canonical(properties[key])}`);
  }
  if (type && LAMBDA_EXPOSURES.has(type) && mayBeWorker(properties.FunctionName ?? properties.TargetFunctionArn, isWorker, names)) grants.add(`${type} ${canonical(properties)}`);
  // A permission on another function whose principal is the worker's role lets the worker call it.
  if (type === 'AWS::Lambda::Permission' && properties.Principal !== undefined) {
    // A principal that resolves to a literal (a service, an account) is not the worker's role unless it names it.
    const literal = resolvedText(properties.Principal);
    const worker = literal !== undefined ? mentionsWorker(literal, names) : mayBeWorkerRole(properties.Principal, isWorkerRole, names);
    if (worker) grants.add(`permission for a principal that may be the worker role ${canonical(properties)}`);
  }
  if (type && OPAQUE_TYPES.test(type)) grants.add(`${type} ${id}: the preflight cannot read inside it`);
  if ((ISOLATED_FUNCTION.test(id) || ISOLATED_ROLE.test(id)) && resource?.Condition !== undefined) grants.add(`${id} has the condition ${canonical(resource.Condition)}`);
  if (type === 'AWS::Lambda::Function') {
    // The API calls the function its environment names: it must be the worker.
    const variables = (properties.Environment as { Variables?: unknown } | undefined)?.Variables;
    if (plainObject(variables) && variables.FATTURAPA_WORKER_FUNCTION !== undefined && !ISOLATED_FUNCTION.test(exactRef(variables.FATTURAPA_WORKER_FUNCTION) ?? '')) grants.add(`${id} calls ${canonical(variables.FATTURAPA_WORKER_FUNCTION)} as the worker`);
    if (ISOLATED_FUNCTION.test(id)) {
      // The worker runs as its isolated role, with its own properties only, no code loader and no dynamic reference.
      if (!ISOLATED_ROLE.test(exactRef(properties.Role) ?? '')) grants.add(`worker runs as ${canonical(properties.Role)}`);
      for (const key of Object.keys(properties)) if (!WORKER_PROPERTIES.has(key) || (key === 'PackageType' && properties[key] !== 'Zip')) grants.add(`worker ${key} ${canonical(properties[key])}`);
      if (variables !== undefined && !plainObject(variables)) grants.add(`worker environment ${canonical(variables)}`);
      for (const name of CODE_LOADERS) if (plainObject(variables) && variables[name] !== undefined) grants.add(`worker ${name} ${canonical(variables[name])}`);
      if (JSON.stringify(properties).includes('{{resolve:')) grants.add('worker dynamic reference ({{resolve:…}})');
    } else {
      // Another function on the worker's role would share its exemption from every check above.
      const roleRef = exactRef(properties.Role);
      if (roleRef !== undefined ? ISOLATED_ROLE.test(roleRef) : mentionsWorker(properties.Role, names)) grants.add(`function ${id} runs as the worker role`);
    }
  }
  return grants;
}

/** Stack-level: template parts the preflight cannot read, new in this diff (a macro or SAM transform). */
export function opaqueTemplate(before: CfnTemplate | null, after: CfnTemplate | null): string[] {
  const transforms = (template: CfnTemplate | null) => canonical((template as { Transform?: unknown } | null)?.Transform ?? null);
  const inline = (template: CfnTemplate | null) => (JSON.stringify(template ?? {}).match(/"Fn::Transform"/g) ?? []).length;
  return [
    ...(transforms(after) !== transforms(before) && transforms(after) !== 'null' ? [`template Transform ${transforms(after)}`] : []),
    ...(inline(after) > inline(before) ? ['a new Fn::Transform'] : []),
  ];
}

/** Stack-level: the worker or its role removed or renamed, which would switch every per-resource check off. */
export function isolationRemoved(before: Readonly<Record<string, CfnResource>>, after: Readonly<Record<string, CfnResource>>): string[] {
  return ([[ISOLATED_FUNCTION, 'AWS::Lambda::Function'], [ISOLATED_ROLE, 'AWS::IAM::Role']] as const).flatMap(([pattern, kind]) => {
    const had = Object.keys(before).filter(id => pattern.test(id) && before[id]!.Type === kind);
    return had.length > 0 && !Object.keys(after).some(id => pattern.test(id) && after[id]!.Type === kind) ? [`${had.join(', ')} removed, renamed or retyped`] : [];
  });
}

const servicesOnly = (principal: unknown) => !!principal && typeof principal === 'object' && !Array.isArray(principal) && Object.keys(principal).length > 0 && Object.keys(principal).every(kind => kind === 'Service');

/** A resource a template value points at: `local` when it is a Ref or GetAtt in the template that holds the value. */
export interface Reference { stack: string; logicalId: string; local: boolean }

/** A value with every intrinsic replaced by `{}`, to read the literal shape of an ARN. */
const literalShape = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(literalShape).join('');
  const object = value as Record<string, any> | null;
  if (object && Array.isArray(object['Fn::Join'])) return list(object['Fn::Join'][1]).map(literalShape).join(String(object['Fn::Join'][0]));
  if (object && typeof object['Fn::Sub'] === 'string') return object['Fn::Sub'].replace(/\$\{[^}]*\}/g, '{}');
  return '{}';
};
/** A policy Resource element that covers every bucket, key or secret (`*`, or a wildcard in the bucket, key or secret part). */
export function wildcardResource(element: unknown): boolean {
  const text = literalShape(element);
  if (text === '*') return true;
  const arn = /^arn:[^:]*:([^:]*):[^:]*:[^:]*:(.*)$/.exec(text);
  if (!arn) return false;
  const [, service, rest] = arn;
  if (/[*?]/.test(service)) return true;
  if (service === 's3') return /[*?]/.test(rest.split('/')[0]);
  if (service === 'secretsmanager') return /[*?]/.test(rest.replace(/-\?{6}$/, ''));
  return service === 'kms' && /[*?]/.test(rest);
}
/** Secrets Manager actions that take no resource: granted on `*`, they reach no secret. */
const NO_RESOURCE = /^secretsmanager:(?:ListSecrets|GetRandomPassword)$/i;
const reachesStorage = (action: string) => {
  const service = action.split(':')[0];
  return (globMatches(service, 's3') || globMatches(service, 'kms') || globMatches(service, 'secretsmanager')) && !NO_RESOURCE.test(action);
};
/** What a wide grant of `action` covers, by service. */
const wideScope = (action: string) => ({ s3: 'every bucket', kms: 'every key', secretsmanager: 'every secret' } as Record<string, string>)[action.split(':')[0]!.toLowerCase()] ?? 'every bucket, key and secret';

/**
 * Resolves template values to the resources they point at, across every stack of the plan and its dependencies: a Ref
 * or GetAtt, an import of another stack's export, or a literal bucket name or ARN that carries a protected resource's
 * logical ID (CloudFormation-generated names do). An import of an unknown export resolves to an unknown reference.
 */
export function referenceResolver(input: Pick<PreflightInput, 'stacks' | 'dependencies'>) {
  const states = [...input.stacks, ...(input.dependencies ?? [])];
  const exported = new Map<string, { stack: string; value: unknown }>();
  for (const state of states) for (const template of [state.before, state.after]) {
    for (const output of Object.values(template?.Outputs ?? {})) if (typeof output.Export?.Name === 'string') exported.set(output.Export.Name, { stack: state.name, value: output.Value });
  }
  const literal = (text: string, stack: string, found: Reference[]) => {
    const stage = /^Openfatture-(dev|prod)-/.exec(stack)?.[1];
    for (const item of PROTECTED_RESOURCES) {
      const name = item.physicalName?.replace('{stage}', stage ?? '');
      const carries = [item.deployedLogicalId, name].some(part => part && text.toLowerCase().includes(part.toLowerCase()));
      if (stage && item.deployedLogicalId && carries) found.push({ stack: `Openfatture-${stage}-${item.stack}`, logicalId: item.deployedLogicalId, local: false });
    }
  };
  const walk = (value: unknown, stack: string, local: boolean, found: Reference[]): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item, stack, local, found); return; }
    if (typeof value === 'string') { literal(value, stack, found); return; }
    if (!value || typeof value !== 'object') return;
    const object = value as Record<string, unknown>;
    if (typeof object.Ref === 'string') { if (!object.Ref.startsWith('AWS::')) found.push({ stack, logicalId: object.Ref, local }); return; }
    if ('Fn::GetAtt' in object) {
      const target = object['Fn::GetAtt'];
      const id = Array.isArray(target) ? target[0] : typeof target === 'string' ? target.split('.')[0] : undefined;
      if (typeof id === 'string') found.push({ stack, logicalId: id, local });
      return;
    }
    if ('Fn::ImportValue' in object) {
      const name = object['Fn::ImportValue'];
      const source = typeof name === 'string' ? exported.get(name) : undefined;
      if (source) { walk(source.value, source.stack, false, found); return; }
      const before = found.length;
      walk(name, stack, false, found);
      if (found.length === before) found.push({ stack: '', logicalId: typeof name === 'string' ? name : canonical(name), local: false });
      return;
    }
    if ('Fn::Sub' in object) {
      const [text, variables] = Array.isArray(object['Fn::Sub']) ? object['Fn::Sub'] : [object['Fn::Sub'], undefined];
      for (const match of String(text).matchAll(/\$\{([A-Za-z0-9]+)(?:\.[A-Za-z0-9.]+)?\}/g)) {
        if (!(variables && typeof variables === 'object' && match[1] in variables)) found.push({ stack, logicalId: match[1], local });
      }
      literal(String(text), stack, found);
      if (variables) walk(variables, stack, local, found);
      return;
    }
    for (const item of Object.values(object)) walk(item, stack, local, found);
  };
  const resolve = (value: unknown, stack: string): Reference[] => { const found: Reference[] = []; walk(value, stack, true, found); return found; };
  /** The protected entry (and the frozen one) a reference lands on; an unknown reference lands on none. */
  const describe = (reference: Reference): { entry?: ProtectedResource; frozen?: ProtectedResource } => {
    if (!reference.stack) return {};
    const state = states.find(item => item.name === reference.stack);
    const resource = state?.after?.Resources?.[reference.logicalId] ?? state?.before?.Resources?.[reference.logicalId];
    if (!resource) {
      const entry = PROTECTED_RESOURCES.find(item => item.deployedLogicalId === reference.logicalId && item.stack === stackRole(reference.stack));
      return { entry, frozen: entry?.frozen ? entry : undefined };
    }
    const entry = protectedEntry(reference.stack, reference.logicalId, resource);
    return { entry: entry && 'stack' in entry ? entry : undefined, frozen: frozenEntry(reference.stack, reference.logicalId, resource) };
  };
  return { resolve, describe };
}
type Resolver = ReturnType<typeof referenceResolver>;

/** A value naming a user pool: a Cognito ARN, or a reference that lands on an `AWS::Cognito::UserPool` in any stack. */
function namesUserPool(value: unknown, stack: string, resolver: Resolver, templates: Array<CfnTemplate | null>): boolean {
  if (value === undefined) return false;
  if (/arn:aws[a-z-]*:cognito-idp:/.test(JSON.stringify(value))) return true;
  return resolver.resolve(value, stack).some(reference => resolver.describe(reference).entry?.type === 'AWS::Cognito::UserPool'
    || (reference.local && templates.some(template => template?.Resources?.[reference.logicalId]?.Type === 'AWS::Cognito::UserPool')));
}
const cognitoEnvironment = (resource: CfnResource | undefined) => Object.fromEntries(Object.entries(resource?.Properties?.Environment?.Variables ?? {}).filter(([name]) => name.startsWith('COGNITO_')));
const AUTHORIZERS: Record<string, string> = { 'AWS::ApiGatewayV2::Authorizer': 'JwtConfiguration', 'AWS::ApiGateway::Authorizer': 'ProviderARNs' };
/**
 * Cognito settings that live outside `AWS::Cognito::*` (PR-15, plan §8.0 "any Cognito setting"): the WAF association
 * of a user pool, a web ACL that protects one, the pool and client an API authorizer or a function trusts.
 */
function userPoolSurface(stack: string, id: string, old: CfnResource | undefined, next: CfnResource | undefined, templates: Array<CfnTemplate | null>, resolver: Resolver): string | undefined {
  const type = (next ?? old)!.Type;
  const protectsPool = (resource: CfnResource | undefined) => resource?.Type === 'AWS::WAFv2::WebACLAssociation' && namesUserPool(resource.Properties?.ResourceArn, stack, resolver, templates);
  if (protectsPool(old) || protectsPool(next)) return `the WAF association of a user pool changes (${type})`;
  if (type === 'AWS::WAFv2::WebACL' && templates.some(template => Object.values(template?.Resources ?? {}).some(resource => protectsPool(resource) && JSON.stringify(resource.Properties?.WebACLArn ?? null).includes(`"${id}"`)))) {
    return `the web ACL that protects a user pool changes (${type})`;
  }
  const authorizer = AUTHORIZERS[type];
  if (authorizer && !same(old?.Properties?.[authorizer], next?.Properties?.[authorizer])) return `the user pool or app client an API authorizer trusts changes (${type} ${authorizer})`;
  if (type === 'AWS::Lambda::Function' && !same(cognitoEnvironment(old), cognitoEnvironment(next))) return 'the user pool or app client a function trusts changes (COGNITO_* environment)';
  return undefined;
}

/** Unknown text inside a built string: an intrinsic or a `${…}` the preflight cannot evaluate. */
const UNKNOWN = '\u0001';
/** The text a `Fn::Join` or `Fn::Sub` builds, with UNKNOWN for whatever only CloudFormation can evaluate. */
export function builtText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return UNKNOWN;
  const intrinsic = value as Record<string, unknown>;
  if (Array.isArray(intrinsic['Fn::Join'])) {
    const [separator, parts] = intrinsic['Fn::Join'] as [unknown, unknown];
    return Array.isArray(parts) ? parts.map(builtText).join(typeof separator === 'string' ? separator : UNKNOWN) : UNKNOWN;
  }
  if (intrinsic['Fn::Sub'] !== undefined) {
    const [template, variables] = (Array.isArray(intrinsic['Fn::Sub']) ? intrinsic['Fn::Sub'] : [intrinsic['Fn::Sub']]) as [unknown, Record<string, unknown> | undefined];
    let text = builtText(template);
    for (const [name, item] of Object.entries(variables ?? {})) text = text.replaceAll(`\${${name}}`, builtText(item));
    return text.replace(/\$\{[^}]*\}/g, UNKNOWN);
  }
  return UNKNOWN;
}
/**
 * A dynamic reference that may read a secret (CloudFormation resolves it with the deployer's rights): any
 * `{{resolve:` but a plain `ssm:` parameter, including one whose service only CloudFormation can work out.
 */
const SECRET_REFERENCE = /\{\{\s*resolve\s*:(?!ssm:)/;
/** Each dynamic reference that may read a secret in a resource's properties: the string, or the whole `Fn::Join`/`Fn::Sub` that builds one. */
export function secretReferences(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') { if (SECRET_REFERENCE.test(value)) found.add(value); }
  else if (Array.isArray(value)) for (const item of value) secretReferences(item, found);
  else if (value && typeof value === 'object') {
    const intrinsic = value as Record<string, unknown>;
    const built = intrinsic['Fn::Join'] !== undefined || intrinsic['Fn::Sub'] !== undefined;
    // Also with the unknown parts left out: `{{resol` + an intrinsic that yields '' + `ve:…` is still a reference.
    const text = built ? builtText(value) : '';
    if (built && (SECRET_REFERENCE.test(text) || SECRET_REFERENCE.test(text.replaceAll(UNKNOWN, '')))) found.add(canonical(value));
    else for (const item of Object.values(value)) secretReferences(item, found);
  }
  return found;
}
/**
 * A policy document with an Allow that may use Secrets Manager (an action of it, `*`, a service wildcard or NotAction).
 * A document, statement or action the preflight cannot read (an intrinsic, a malformed value) counts as one.
 */
function readsSecrets(document: unknown): boolean {
  if (!document || typeof document !== 'object' || intrinsic(document)) return true;
  const statements = (document as { Statement?: unknown }).Statement;
  if (intrinsic(statements)) return true;
  return list(statements).some(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || intrinsic(item)) return true;
    const statement = item as Record<string, unknown>;
    return statement.Effect !== 'Deny' && (statement.NotAction !== undefined || list(statement.Action).some(action => typeof action !== 'string' || /^(?:\*|secretsmanager:.*|secretsmanager\*.*)$/i.test(action)));
  });
}
/**
 * The roles of a template that may read secrets, by logical ID, or `all` when a policy that may read them is attached
 * to a role the preflight cannot name (a literal role name, an intrinsic): it then fails closed.
 */
function secretRoles(resources: Record<string, CfnResource>): Set<string> | 'all' {
  const roles = new Set<string>();
  // Managed policies of this template known not to read secrets; any other Ref (a parameter, another type) may.
  const harmless = new Set(Object.entries(resources).filter(([, resource]) => resource.Type === 'AWS::IAM::ManagedPolicy' && !readsSecrets(resource.Properties?.PolicyDocument)).map(([id]) => id));
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type === 'AWS::IAM::Role') {
      const policies = resource.Properties?.Policies;
      const inline = intrinsic(policies) || list(policies).some((policy: any) => !policy || typeof policy !== 'object' || intrinsic(policy) || readsSecrets(policy.PolicyDocument));
      const attached = intrinsic(resource.Properties?.ManagedPolicyArns) || list(resource.Properties?.ManagedPolicyArns).some(arn => (arn && typeof arn === 'object' && 'Ref' in arn) ? !harmless.has(String((arn as { Ref: unknown }).Ref)) : !routineManagedPolicy(arn));
      if (inline || attached) roles.add(id);
    }
    if (['AWS::IAM::Policy', 'AWS::IAM::ManagedPolicy'].includes(resource.Type) && readsSecrets(resource.Properties?.PolicyDocument)) {
      for (const role of list(resource.Properties?.Roles)) {
        if (role && typeof role === 'object' && 'Ref' in role) roles.add(String((role as { Ref: unknown }).Ref));
        else return 'all';
      }
    }
  }
  return roles;
}
/** The logical ID of a function's role when it is this template's role by `Fn::GetAtt` (array or `Role.Arn` form); undefined otherwise. */
const localRole = (resource: CfnResource | undefined): string | undefined => {
  const role = resource?.Properties?.Role;
  const target = role && typeof role === 'object' ? (role as Record<string, unknown>)['Fn::GetAtt'] : undefined;
  if (Array.isArray(target) && target[1] === 'Arn') return String(target[0]);
  if (typeof target === 'string' && target.endsWith('.Arn')) return target.slice(0, -'.Arn'.length);
  return undefined;
};
/** A function that may now read secrets through its role: a new one, or one whose role changed, on a role that may, or on one the preflight cannot name. */
function readsSecretsThroughRole(old: CfnResource | undefined, next: CfnResource | undefined, resources: Record<string, CfnResource>): string | undefined {
  if (next?.Type !== 'AWS::Lambda::Function' || (old && same(old.Properties?.Role, next.Properties?.Role))) return undefined;
  const role = localRole(next), readers = secretRoles(resources);
  if (role === undefined) return `the function ${old ? 'now runs' : 'runs'} as a role the preflight cannot name (${canonical(next.Properties?.Role)}), which may read secrets`;
  if (readers === 'all' || readers.has(role)) return `the function ${old ? 'now runs' : 'runs'} as ${role}, which may read Secrets Manager secrets`;
  return undefined;
}

/**
 * Grants that deploy rule 4 reserves to the owner (docs/deployment.md): per action, each Allow statement element (an
 * identity or resource policy, anywhere in the properties) that names a `grantsNeedOwner` resource, or a wildcard
 * Resource or a NotResource with an S3 or KMS action. A canonical string per action and element, so that CDK merging
 * statements does not hide or invent a grant.
 */
/**
 * The IAM statements of a resource that may reach a DynamoDB index, canonical: a DynamoDB (or `*`) action on a
 * resource that names an index in any form, or holds a wildcard. A plain table ARN reaches no index.
 */
function indexStatements(resource: CfnResource | undefined): Set<string> {
  const found = new Set<string>();
  const reachesIndex = (statement: any) => [statement?.Action ?? [], statement?.NotAction ?? []].flat().some((action: unknown) => /^(dynamodb:|\*$)/i.test(String(action)))
    && /index|\*/i.test(JSON.stringify(statement?.Resource ?? statement?.NotResource ?? '*'));
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'Statement') { for (const statement of list(item)) if (reachesIndex(statement)) found.add(canonical(statement)); } else walk(item);
    }
  };
  walk(resource?.Properties);
  return found;
}

export function protectedDataGrants(resource: CfnResource | undefined, stack: string, resolver: Resolver): Map<string, string> {
  const grants = new Map<string, string>();
  const statements = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) statements(item); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'AssumeRolePolicyDocument') continue;
      if (key !== 'Statement') { statements(item); continue; }
      for (const statement of list(item) as Array<Record<string, unknown>>) {
        if (!statement || statement.Effect !== 'Allow') continue;
        const actions = statement.NotAction !== undefined ? [`NotAction ${canonical(statement.NotAction)}`] : list(statement.Action).map(action => (typeof action === 'string' ? action : canonical(action)));
        const elements = statement.NotResource !== undefined ? [{ NotResource: statement.NotResource }] : list(statement.Resource);
        const scope = canonical({ Principal: statement.Principal, NotPrincipal: statement.NotPrincipal, Condition: statement.Condition });
        for (const element of elements) {
          const named = [...new Set(resolver.resolve(element, stack).map(reference => resolver.describe(reference).entry).filter(entry => entry?.grantsNeedOwner).map(entry => entry!.id))];
          const wide = statement.NotResource !== undefined || wildcardResource(element);
          for (const action of actions) {
            if (!named.length && !(wide && (statement.NotAction !== undefined || reachesStorage(action)))) continue;
            grants.set(`${action} ${canonical(element)} ${scope}`, named.length ? named.join(', ') : `${wideScope(action)} (${action} on ${literalShape(element) || 'NotResource'})`);
          }
        }
      }
    }
  };
  statements(resource?.Properties);
  return grants;
}

/** Resources and template sections differ (CDK metadata aside). */
export function templatesDiffer(before: CfnTemplate | null, after: CfnTemplate | null): boolean {
  const old = resourcesOf(before), next = resourcesOf(after);
  return Object.keys({ ...old, ...next }).some(id => !old[id] || !next[id] || RESOURCE_FIELDS.some(field => !same(old[id][field], next[id][field])))
    || TEMPLATE_SECTIONS.some(section => !same(before?.[section], after?.[section]));
}

export type Impact = 'replace' | 'may be replaced' | 'destroy' | 'orphan';
/** Resource lines of `cdk diff` output: stack → logical ID → change marker. */
export function parseCdkDiff(text: string): Map<string, Map<string, { op: string; type: string; impact?: Impact }>> {
  const stacks = new Map<string, Map<string, { op: string; type: string; impact?: Impact }>>();
  let current: Map<string, { op: string; type: string; impact?: Impact }> | undefined;
  for (const raw of text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const header = /^Stack (\S+)/.exec(raw);
    if (header) { current = new Map(); stacks.set(header[1], current); continue; }
    const line = /^\[([+~\-←])\] ((?:AWS|Custom)::\S+) (.+)$/.exec(raw);
    if (!line || !current) continue;
    let rest = line[3].replace(/\s+\(.*\)$/, '').trim();
    let impact: Impact | undefined;
    for (const candidate of ['may be replaced', 'replace', 'destroy', 'orphan'] as const) {
      if (rest.endsWith(` ${candidate}`)) { impact = candidate; rest = rest.slice(0, -candidate.length - 1); break; }
    }
    current.set(rest.split(' ').pop()!, { op: line[1], type: line[2], impact });
  }
  return stacks;
}

export function runPreflight(input: PreflightInput): PreflightReport {
  const findings: Finding[] = [];
  const add = (severity: Severity, rule: string, stack: string, message: string, logicalId?: string) => findings.push({ severity, rule, stack, message, ...(logicalId ? { logicalId } : {}) });
  const markers = parseCdkDiff(input.diffText ?? '');
  const changed = new Set<string>();
  const gates: Gate[] = [];
  const importers = new Map<string, Set<string>>(Object.entries(input.importers ?? {}).map(([name, stacks]) => [name, new Set(stacks)]));
  for (const stack of input.stacks) for (const template of [stack.before, stack.after]) {
    for (const name of importedExports(template)) (importers.get(name) ?? importers.set(name, new Set()).get(name)!).add(stack.name);
  }
  let resourceChanges = 0, indexChanges = 0;
  /** What else changes with an index creation or deletion: its table's other fields, its stack's template sections. */
  const indexRiders: string[] = [], indexStacks = new Set<string>();
  /** Stacks whose diff adds an IAM statement on a DynamoDB index: the index must be ACTIVE before they deploy. */
  const indexGrants = new Set<string>();
  const resolver = referenceResolver(input);

  for (const stack of input.stacks) {
    const role = stackRole(stack.name);
    if (!role) { add('blocked', 'unknown-stack', stack.name, 'only Openfatture-<stage>-{Data,Identity,App,SdiTest} stacks are deployable'); continue; }
    if (!stack.after) {
      if (stack.before) add('blocked', 'stack-not-synthesized', stack.name, 'the stack is deployed but missing from the synthesized assembly: the context profile no longer produces it');
      continue;
    }
    const before = resourcesOf(stack.before), after = resourcesOf(stack.after);
    const stackMarkers = markers.get(stack.name) ?? new Map();
    let poolChanged = false;
    // TTL changes of this stack's tables, and whether anything else of the stack changes with them.
    let ttlChanges = 0, otherChanges = 0;
    for (const id of new Set([...Object.keys(before), ...Object.keys(after), ...stackMarkers.keys()])) {
      const old = before[id], next = after[id], marker = stackMarkers.get(id);
      if (!old && !next) continue;
      if (old && next && !marker && RESOURCE_FIELDS.every(field => same(old[field], next[field]))) continue;
      changed.add(stack.name);
      resourceChanges += 1;
      const type = (next ?? old)!.Type;
      // A TTL change may come with a new stream on the same table (PR-14), nothing else of the stack.
      if ((type === 'AWS::DynamoDB::Table' || type === 'AWS::DynamoDB::GlobalTable') && old && next && old.Type === next.Type
        && !same(old.Properties?.TimeToLiveSpecification, next.Properties?.TimeToLiveSpecification)) {
        ttlChanges += 1;
        const was = old.Properties?.TimeToLiveSpecification, is = next.Properties?.TimeToLiveSpecification;
        if (was?.Enabled && is?.Enabled && was.AttributeName !== is.AttributeName) add('blocked', 'ttl-alone', stack.name, 'renaming the TTL attribute takes two deploys at least an hour apart: disable TTL, then enable it on the new attribute', id);
        // A new stream with only its view type: anything more (a resource policy) is another call, another change.
        const stream = next.Properties?.StreamSpecification;
        const streamAdded = !old.Properties?.StreamSpecification && !!stream && typeof stream === 'object' && Object.keys(stream).join() === 'StreamViewType';
        const rest = (resource: CfnResource): CfnResource => ({ ...resource, Properties: { ...resource.Properties, TimeToLiveSpecification: undefined, ...(streamAdded ? { StreamSpecification: undefined } : {}) } });
        if (marker?.impact || RESOURCE_FIELDS.some(field => !same(rest(old)[field], rest(next)[field]))) otherChanges += 1;
      } else otherChanges += 1;
      const removed = !next;
      const replaced = !!old && !!next && (old.Type !== next.Type || marker?.impact === 'replace' || marker?.impact === 'may be replaced'
        || (REPLACEMENT_PROPERTIES[old.Type] ?? []).some(property => !same(old.Properties?.[property], next.Properties?.[property])));
      const entry = protectedEntry(stack.name, id, (old ?? next)!);
      if (entry && old && (removed || replaced || marker?.impact === 'destroy' || marker?.impact === 'orphan')) {
        add('blocked', 'protected-resource', stack.name, `protected ${entry.id} would be ${removed ? 'deleted' : 'replaced'}`, id);
      } else if (entry && next && (!retains(next.DeletionPolicy) || next.UpdateReplacePolicy !== 'Retain')) {
        add('blocked', 'protected-retain', stack.name, `protected ${entry.id} must keep DeletionPolicy Retain (or RetainExceptOnCreate) and UpdateReplacePolicy Retain`, id);
      } else if (!entry && retains(old?.DeletionPolicy) && (removed || replaced)) {
        add('owner', 'retained-resource', stack.name, `retained ${type} would be ${removed ? 'removed' : 'replaced'} and the old one orphaned`, id);
      }
      if (entry && old && next && type === 'AWS::SecretsManager::Secret' && SECRET_VALUE_PROPERTIES.some(property => !same(old.Properties?.[property], next.Properties?.[property]))) {
        add('blocked', 'protected-secret-value', stack.name, `protected ${entry.id} would get a new value (a changed ${SECRET_VALUE_PROPERTIES.join(' or ')})`, id);
      }
      // Rotation, or an attachment that rewrites the value, gives a protected secret a new value from outside it. Fails
      // closed: a SecretId that does not resolve to unprotected secrets of this stack (a name, an ARN) may be one.
      if (next && SECRET_WRITERS.includes(type) && !same(old?.Properties, next.Properties)) {
        const secretId = next.Properties?.SecretId;
        const references = resolver.resolve(secretId, stack.name);
        const hit = references.map(reference => resolver.describe(reference).entry).find(entry => entry?.type === 'AWS::SecretsManager::Secret');
        const local = Object.keys(after).find(candidate => after[candidate]!.Type === 'AWS::SecretsManager::Secret' && secretShapes(candidate).some(shape => same(secretId, shape)));
        const known = local !== undefined && references.every(reference => reference.local && reference.logicalId === local);
        if (hit || !known) add('blocked', 'protected-secret-value', stack.name, hit ? `${type} would give protected ${hit.id} a new value` : `${type} names a secret the preflight cannot resolve to an unprotected one of this stack`, id);
      }
      // A resource that configures a bucket (policy, access point, notifications): its bucket may be frozen or
      // protected even when the resource itself lives in another construct or stack.
      const configures = BUCKET_CONFIG[type];
      const configured = configures ? [old, next].filter((item): item is CfnResource => !!item).flatMap(item => configures(item.Properties ?? {}).filter(value => value !== undefined)) : [];
      let frozenTarget: ProtectedResource | undefined, external = false;
      const foreign = new Set<string>();
      for (const value of configured) {
        const local = !!value && typeof value === 'object' && ('Ref' in value || 'Fn::GetAtt' in value);
        const references = resolver.resolve(value, stack.name);
        if (!local && !references.length) external = true;
        for (const reference of references) {
          const { entry, frozen } = resolver.describe(reference);
          frozenTarget ??= frozen;
          if (entry && !(reference.local && underConstruct(stack.name, id, (next ?? old)!, entry.id))) foreign.add(entry.id);
          else if (!entry && !reference.local) external = true;
        }
      }
      // Frozen means "as deployed": a stack that was never deployed (a fresh account or a rebuild) has nothing to match.
      const frozen = (old && frozenEntry(stack.name, id, old)) || (next && frozenEntry(stack.name, id, next)) || frozenTarget;
      const frozenChange = !!frozen && !!stack.before && (!old || !next || !!marker?.impact || RESOURCE_FIELDS.some(field => !same(untagged(old)[field], untagged(next)[field])));
      if (frozenChange) {
        add('blocked', 'frozen-resource', stack.name, `${frozen!.id} is frozen (${frozen!.frozen!.reason}): ${type} would be ${!old ? 'added' : removed ? 'removed' : 'changed'}`, id);
      } else if (foreign.size) {
        add('blocked', 'protected-bucket-config', stack.name, `${type} configures protected ${[...foreign].join(', ')} from outside its construct: S3 keeps one ${type === 'Custom::S3BucketNotifications' ? 'notification configuration' : 'policy'} per bucket, so it would replace the one the Data stack owns`, id);
      } else if (external) {
        add('owner', 'external-bucket-config', stack.name, `${type} configures a bucket this stack does not define`, id);
      }
      if (type === 'AWS::S3::Bucket' && entry && 'stack' in entry && next) {
        if (next.Properties?.ObjectLockConfiguration !== undefined) add('blocked', 'object-lock-default', stack.name, `protected ${entry.id} must have no ObjectLockConfiguration: retention is set per object, never by a bucket default (SEC-10, ADR-0021)`, id);
        if (old && !same(old.Properties?.ObjectLockEnabled, next.Properties?.ObjectLockEnabled)) add('blocked', 'object-lock-enabled', stack.name, `ObjectLockEnabled of protected ${entry.id} never changes after creation`, id);
      }
      if (type.startsWith('AWS::Cognito::')) {
        add('owner', 'cognito', stack.name, `Cognito setting changes (${type})`, id);
        if (type === 'AWS::Cognito::UserPool') poolChanged = true;
        const immutable = old && next ? (COGNITO_IMMUTABLE[type] ?? []).filter(property => !same(old.Properties?.[property], next.Properties?.[property])) : [];
        if (immutable.length) add('blocked', 'cognito-immutable', stack.name, `${immutable.join(', ')} cannot change on an existing ${type}`, id);
      }
      // Deploy rule 4: the fiscal-credential secrets and their resource policies change only with the owner (PR-19), and
      // so does anything that reads one without a new grant: a dynamic reference, or a function newly running as a role
      // that may read secrets.
      if (type.startsWith('AWS::SecretsManager::')) add('owner', 'fiscal-credential', stack.name, `${type} ${old ? (removed ? 'removed' : 'changed') : 'added'}: Secrets Manager holds the fiscal-credential secrets (deploy rule 4)`, id);
      const oldReferences = secretReferences(old?.Properties);
      if ([...secretReferences(next?.Properties)].some(reference => !oldReferences.has(reference))) add('owner', 'fiscal-credential', stack.name, `a new dynamic reference to a secret (${type}): CloudFormation resolves it with the deployer's rights (deploy rule 4)`, id);
      const roleRead = readsSecretsThroughRole(old, next, after);
      if (roleRead) add('owner', 'fiscal-credential', stack.name, `${roleRead} (deploy rule 4)`, id);
      const poolSurface = userPoolSurface(stack.name, id, old, next, [stack.before, stack.after], resolver);
      if (poolSurface) add('owner', 'cognito', stack.name, poolSurface, id);
      // CloudFormation writes the validation CNAME of a DNS-validated ACM certificate into the hosted zone itself.
      if (type === 'AWS::CertificateManager::Certificate' && [old, next].some(resource => list(resource?.Properties?.DomainValidationOptions).some((option: any) => option?.HostedZoneId))) {
        add('owner', 'dns', stack.name, `ACM DNS validation ${old ? (removed ? 'removal' : 'change') : 'addition'}: CloudFormation writes a validation CNAME into the hosted zone (${type})`, id);
      }
      if (type === 'AWS::ApiGateway::Stage' && next?.Properties?.AccessLogSetting && !old?.Properties?.AccessLogSetting && !gates.some(gate => gate.kind === 'apigateway-logging-role' && gate.stack === stack.name)) {
        gates.push({ kind: 'apigateway-logging-role', stack: stack.name });
      }
      if (DNS_TYPES.has(type)) {
        add('owner', 'dns', stack.name, `Route 53 ${old ? (removed ? 'removal' : 'change') : 'addition'} (${type})`, id);
        if (old) add('domain', 'dns-existing', stack.name, `an existing DNS record would be ${removed ? 'deleted' : 'modified'}`, id);
      }
      for (const path of old && next ? DOMAIN_SURFACES[type] ?? [] : []) {
        if (!same(at(old.Properties, path), at(next!.Properties, path))) add('domain', 'domain-context', stack.name, `${path} changes`, id);
      }
      if (type === 'AWS::DynamoDB::Table' && old && next) {
        if (!same(old.Properties?.KeySchema, next.Properties?.KeySchema)) add('blocked', 'key-schema', stack.name, 'a DynamoDB key schema never changes', id);
        const oldIndexes = indexesOf(old), nextIndexes = indexesOf(next);
        for (const [name, index] of oldIndexes) {
          const updated = nextIndexes.get(name);
          if (updated && (!same(index.KeySchema, updated.KeySchema) || !same(index.Projection, updated.Projection))) add('blocked', 'gsi-modified', stack.name, `GSI ${name} cannot change its keys or projection in place`, id);
        }
        // CloudFormation creates or deletes one GSI per table update; a renamed index is a delete plus a create.
        const created = [...nextIndexes.keys()].filter(name => !oldIndexes.has(name)), deleted = [...oldIndexes.keys()].filter(name => !nextIndexes.has(name));
        indexChanges += created.length + deleted.length;
        // An index created or deleted alone: nothing else of its table may change in the same update (the new index's
        // key attribute definitions aside). UpdateTable takes nothing else until the index backfills, so a rider can fail
        // after the creation started and roll back to a half-created index that CloudFormation leaves in place.
        if (created.length + deleted.length) {
          const changing = new Set([...created, ...deleted]);
          const keys = new Set([...created.map(name => nextIndexes.get(name)), ...deleted.map(name => oldIndexes.get(name))].flatMap(index => list(index?.KeySchema).map((key: any) => key?.AttributeName)));
          // Only a key attribute added with a created index, or removed with a deleted one, is part of the change: a
          // definition on both sides is compared, its type included, in any order.
          const defined = (resource: CfnResource) => new Set(list(resource.Properties?.AttributeDefinitions).map((definition: any) => definition?.AttributeName));
          const rest = (resource: CfnResource, other: CfnResource): CfnResource => ({ ...resource, Properties: { ...resource.Properties,
            AttributeDefinitions: list(resource.Properties?.AttributeDefinitions).filter((definition: any) => !(keys.has(definition?.AttributeName) && !defined(other).has(definition?.AttributeName)))
              .sort((a: any, b: any) => String(a?.AttributeName).localeCompare(String(b?.AttributeName))),
            GlobalSecondaryIndexes: list(resource.Properties?.GlobalSecondaryIndexes).filter((index: any) => !changing.has(index?.IndexName)) } });
          if (marker?.impact || RESOURCE_FIELDS.some(field => !same(rest(old, next)[field], rest(next, old)[field]))) indexRiders.push(`${stack.name}/${id}`);
          indexStacks.add(stack.name);
        }
      }
      if (type.startsWith('Custom::') || type === 'AWS::CloudFormation::CustomResource') {
        const routine = !!old && !!next && ROUTINE_CUSTOM_RESOURCES.has(type) && old.Type === next.Type && same(old.Properties?.ServiceToken, next.Properties?.ServiceToken);
        if (!routine) add('owner', 'custom-resource', stack.name, `custom resource ${type} ${old ? (removed ? 'removed' : 'changed') : 'added'}: its handler can change any resource, Cognito settings included`, id);
      }
      if (role !== 'Data') {
        const granted = indexStatements(old);
        if ([...indexStatements(next)].some(statement => !granted.has(statement))) indexGrants.add(stack.name);
      }
      const oldGrants = privilegedGrants(old);
      const granted = [...privilegedGrants(next)].filter(grant => !oldGrants.has(grant));
      if (granted.length) add('owner', 'iam-privileged', stack.name, `new privileged grant: ${granted.slice(0, 3).join('; ')}${granted.length > 3 ? ` (+${granted.length - 3} more)` : ''}`, id);
      if (role === 'App') {
        // Data, Identity and SdiTest changes need the owner anyway; rule 4 is what keeps such grants out of App-only diffs.
        const oldData = protectedDataGrants(old, stack.name, resolver);
        const dataGrants = [...new Set([...protectedDataGrants(next, stack.name, resolver)].filter(([grant]) => !oldData.has(grant)).map(([, target]) => target))];
        if (dataGrants.length) add('owner', 'protected-data-grant', stack.name, `new grant on ${dataGrants.join('; ')}: deploy rule 4 reserves it to the owner`, id);
        const oldIsolation = isolationGrants(id, old, before);
        const isolation = [...isolationGrants(id, next, after)].filter(grant => !oldIsolation.has(grant));
        if (isolation.length) add('owner', 'isolated-role', stack.name, `the fatturapa worker holds no data access and only the API invokes it (SEC-12): ${isolation.slice(0, 2).join('; ')}${isolation.length > 2 ? ` (+${isolation.length - 2} more)` : ''}`, id);
      }
    }
    if (role === 'App') for (const removal of isolationRemoved(before, after)) add('owner', 'isolated-role', stack.name, `the fatturapa worker's isolation checks need its logical IDs (SEC-12): ${removal}`);
    if (role === 'App') for (const part of opaqueTemplate(stack.before, stack.after)) add('owner', 'isolated-role', stack.name, `the preflight cannot read inside ${part}, so it cannot show the fatturapa worker stays isolated (SEC-12)`);

    // DynamoDB takes one TTL change per table per hour: if anything else in the same stack update failed after it, the
    // rollback could not undo it and the stack would stop in UPDATE_ROLLBACK_FAILED on a protected table.
    // TTL and stream view settings are literal on every table, so the comparison above sees every change (CDK writes
    // them so); a Conditions, Mappings, Parameters or Transform change could otherwise flip them unseen. A macro (a
    // Transform, or an Fn::Transform anywhere) reruns on every update, unchanged or not, so a TTL change never goes out
    // with one.
    for (const [id, resource] of Object.entries(after)) {
      if ((resource.Type === 'AWS::DynamoDB::Table' || resource.Type === 'AWS::DynamoDB::GlobalTable') && streamOrTtlIntrinsic(resource)) add('blocked', 'ttl-alone', stack.name, 'TTL and stream view settings must be literal values', id);
    }
    const macro = stack.after?.Transform !== undefined || holdsKey(stack.after, 'Fn::Transform');
    if (indexStacks.has(stack.name) && (macro || [...SECTIONS_OF_RESOURCES, 'Outputs'].some(section => !same(stack.before?.[section], stack.after?.[section])))) indexRiders.push(`${stack.name} template sections`);
    if (ttlChanges && (macro || SECTIONS_OF_RESOURCES.some(section => !same(stack.before?.[section], stack.after?.[section])))) otherChanges += 1;
    if (ttlChanges && (ttlChanges > 1 || otherChanges)) add('blocked', 'ttl-alone', stack.name, 'a TTL change deploys alone: one table, no other resource change of its stack (a new stream with only its view type on that table aside), no change to the template\'s Conditions, Mappings, Parameters or Transform, and no Transform or Fn::Transform in it (a macro reruns on every update). Deploy the stack\'s other pending changes from a main without the TTL change (before merging it), then plan again');
    const oldExports = exportsOf(stack.before), newExports = exportsOf(stack.after);
    for (const [name, value] of oldExports) {
      if (newExports.get(name) === value) continue;
      const users = [...(importers.get(name) ?? [])].filter(user => user !== stack.name);
      const what = newExports.has(name) ? 'changed' : 'removed';
      if (users.length) add('blocked', 'export-in-use', stack.name, `export ${name} is imported by ${users.join(', ')} and would be ${what}`);
      else if (what === 'removed') add('owner', 'export-removed', stack.name, `export ${name} would be removed`);
    }
    const oldGated = stack.before?.Metadata?.[GATED_CONTEXT_METADATA] ?? {}, newGated = stack.after.Metadata?.[GATED_CONTEXT_METADATA] ?? {};
    for (const key of new Set([...Object.keys(oldGated), ...Object.keys(newGated)])) {
      if (!same(oldGated[key], newGated[key])) add('owner', 'gated-context', stack.name, `${key} changes from ${canonical(oldGated[key])} to ${canonical(newGated[key])}`);
    }
    if (TEMPLATE_SECTIONS.some(section => !same(stack.before?.[section], stack.after![section]))) changed.add(stack.name);
    const protection = stack.terminationProtection;
    if (stack.before && protection && protection.before !== protection.after) {
      changed.add(stack.name);
      if (protection.before) add(role === 'App' ? 'owner' : 'blocked', 'termination-protection', stack.name, 'termination protection would be turned off');
    }
    if (!changed.has(stack.name)) continue;
    if (role !== 'App') add('owner', `${role.toLowerCase()}-stack`, stack.name, `${role} stack changes need the owner's approval of the saved diff`);
    if (role === 'Data' && stack.before) gates.push({ kind: 'indexes-active', stack: stack.name, tables: Object.keys(before).filter(id => before[id].Type === 'AWS::DynamoDB::Table') });
    // A narrower key policy must still admit every log group that already uses the key, in any stack or none.
    const keys = Object.keys(after).filter(id => after[id].Type === 'AWS::KMS::Key' && before[id]?.Type === 'AWS::KMS::Key' && !same(before[id].Properties?.KeyPolicy, after[id].Properties?.KeyPolicy));
    if (keys.length) gates.push({ kind: 'key-log-groups', stack: stack.name, keys: keys.map(id => ({ logicalId: id, admits: logsAdmission(after[id].Properties?.KeyPolicy) })) });
    if (role === 'Identity' && poolChanged) {
      const identities = Object.values(before).filter(resource => resource.Type === 'AWS::SES::EmailIdentity').map(resource => String(resource.Properties?.EmailIdentity));
      if (identities.length) gates.push({ kind: 'ses-verified', stack: stack.name, identities });
      else add('blocked', 'ses-first', stack.name, 'the SES identity must be deployed (and verified) in an earlier Identity deploy than the user pool');
    }
  }

  if (indexChanges > 1) add('blocked', 'gsi-count', '*', `${indexChanges} GSI creations or deletions: at most one per deploy (a rename is both)`);
  if (indexChanges === 1 && (resourceChanges > 1 || indexRiders.length)) {
    add('blocked', 'gsi-alone', '*', `a deploy that creates or deletes a GSI must contain no other change: no other resource, no other field of its table (the index's key attribute definitions aside), no change to its stack's Outputs, Conditions, Mappings, Parameters or Transform, and no macro${indexRiders.length ? ` (also changing: ${indexRiders.join(', ')})` : ''}`);
  }
  // A role that starts querying an index (an App or Identity grant on `<table>/index/<name>`) deploys only once every
  // index of the Data stack it depends on is ACTIVE: CloudFormation completes before a new index is, and DynamoDB refuses
  // queries on an index that is still CREATING.
  if (indexGrants.size) {
    for (const data of [...input.stacks, ...(input.dependencies ?? [])].filter(item => stackRole(item.name) === 'Data' && item.before)) {
      if (gates.some(gate => gate.kind === 'indexes-active' && gate.stack === data.name)) continue;
      const deployed = resourcesOf(data.before);
      gates.push({ kind: 'indexes-active', stack: data.name, tables: Object.keys(deployed).filter(id => deployed[id].Type === 'AWS::DynamoDB::Table') });
    }
  }
  for (const problem of input.dependencyProblems ?? []) add('blocked', 'stack-dependencies', '*', problem);
  if (input.dependencies) {
    // A --stacks plan: what the selection imports must already be deployed, and the stacks it leaves out must be current.
    for (const dependency of input.dependencies) {
      if (!dependency.before) add('blocked', 'dependency-undeployed', dependency.name, `the selected stacks depend on ${dependency.name}, which is not deployed: plan it first`);
      else if (templatesDiffer(dependency.before, dependency.after)) add('blocked', 'dependency-pending', dependency.name, `the selected stacks depend on ${dependency.name}, which has undeployed changes: plan ${dependency.name} first, or plan without --stacks`);
    }
    const available = new Set([...input.dependencies.flatMap(dependency => [...exportsOf(dependency.before).keys()]), ...input.stacks.flatMap(stack => [...exportsOf(stack.after).keys()])]);
    for (const stack of input.stacks) for (const name of importedExports(stack.after)) {
      if (!available.has(name)) add('blocked', 'dependency-undeployed', stack.name, `imports ${name}, which no deployed stack exports yet: plan its stack first`);
    }
  }
  if (input.domainName) {
    for (const stack of input.stacks.filter(item => stackRole(item.name) === 'App' && item.after)) {
      const aliases = Object.values(resourcesOf(stack.after)).filter(resource => resource.Type === 'AWS::CloudFront::Distribution').flatMap(resource => resource.Properties?.DistributionConfig?.Aliases ?? []);
      if (!aliases.includes(input.domainName)) add('blocked', 'domain-missing', stack.name, `the web distribution no longer serves ${input.domainName}: the domain context did not reach the app`);
    }
  }
  for (const [key, value] of Object.entries(input.gatedContext ?? {})) {
    if (!input.stacks.some(stack => String(stack.after?.Metadata?.[GATED_CONTEXT_METADATA]?.[key]) === value)) add('blocked', 'gated-context-unrecorded', '*', `${key} is set in the profile but no template records it under ${GATED_CONTEXT_METADATA}, so its change could not be detected`);
  }
  const changedStacks = input.stacks.map(stack => stack.name).filter(name => changed.has(name));
  const appOnly = changedStacks.length > 0 && changedStacks.every(name => stackRole(name) === 'App') && findings.length === 0;
  return { changedStacks, appOnly, findings, gates };
}

export type ApprovalClass = 'nothing' | 'blocked' | 'reviewed' | 'owner' | 'owner-domain';
/** The approval a report needs; the plan's next-step hint and decide() both derive from it. */
export function approvalClass(report: PreflightReport): ApprovalClass {
  const has = (severity: Severity) => report.findings.some(finding => finding.severity === severity);
  if (has('blocked')) return 'blocked';
  if (report.changedStacks.length === 0) return 'nothing';
  if (has('domain')) return 'owner-domain';
  return report.appOnly ? 'reviewed' : 'owner';
}
/** The deploy flags that satisfy an approval class. */
export function approvalFlags(kind: ApprovalClass, diffSha: string): string[] {
  if (kind === 'reviewed') return ['--reviewed', diffSha];
  if (kind === 'owner') return ['--owner-approved', diffSha];
  if (kind === 'owner-domain') return ['--owner-approved', diffSha, '--allow-domain-change'];
  return [];
}

export interface Approval { reviewed?: string; ownerApproved?: string; allowDomainChange?: boolean }
export interface Decision { deploy: boolean; requireApproval: 'never' | 'broadening'; reasons: string[] }

/** Applies §8.0's approval rules to a preflight report and the sha256 of the saved diff. */
export function decide(report: PreflightReport, diffSha: string, approval: Approval): Decision {
  const reasons: string[] = [];
  const kind = approvalClass(report);
  const owner = approval.ownerApproved === diffSha;
  const reviewed = owner || approval.reviewed === diffSha;
  if (report.changedStacks.length === 0) reasons.push('no stack has changes: nothing to deploy');
  for (const finding of report.findings.filter(item => item.severity === 'blocked')) reasons.push(`blocked: ${finding.stack}${finding.logicalId ? `/${finding.logicalId}` : ''}: ${finding.message}`);
  if (approval.ownerApproved && !owner) reasons.push('--owner-approved does not match the sha256 of the saved diff');
  if (approval.reviewed && approval.reviewed !== diffSha) reasons.push('--reviewed does not match the sha256 of the saved diff');
  if (kind === 'owner-domain' && !(owner && approval.allowDomainChange)) reasons.push('the domain context changes: only the owner may deploy it, with --owner-approved <sha> --allow-domain-change');
  if (kind === 'owner' && !owner) reasons.push('owner approval of the saved diff is required: --owner-approved <sha>');
  if (!reviewed) reasons.push('a reviewer must approve the saved diff: --reviewed <sha>');
  return { deploy: reasons.length === 0, requireApproval: kind === 'reviewed' ? 'never' : 'broadening', reasons };
}
