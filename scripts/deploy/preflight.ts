import { GATED_CONTEXT_METADATA, protectedEntry, stackRole } from '../../infra/src/protected.js';
import { importedExports } from '../../infra/src/stack-graph.js';

/**
 * The deploy preflight guard (plan §8.0, ROAD-04). It compares each deployed template with the synthesized
 * one, cross-checks the saved `cdk diff`, and classifies every change:
 * - blocked: never deployable (protected resource replaced or deleted, export in use removed, Cognito
 *   immutable, key schema, GSI rules, cross-stack cycle, context drift);
 * - domain: the domain context changes (needs the owner and an explicit --allow-domain-change);
 * - owner: Data, Identity, SdiTest, DNS, Cognito or gated-context change (needs --owner-approved <sha>).
 * Anything else is an App-only diff, which an agent may deploy after the saved diff is reviewed.
 */
export interface CfnResource { Type: string; Properties?: Record<string, any>; DeletionPolicy?: string; UpdateReplacePolicy?: string; Metadata?: Record<string, unknown>; [key: string]: unknown }
export interface CfnTemplate { Resources?: Record<string, CfnResource>; Outputs?: Record<string, { Value?: unknown; Export?: { Name?: unknown } }>; Metadata?: Record<string, any>; [section: string]: unknown }
export interface StackState { name: string; before: CfnTemplate | null; after: CfnTemplate | null }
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
}
export type Severity = 'blocked' | 'domain' | 'owner';
export interface Finding { severity: Severity; rule: string; stack: string; logicalId?: string; message: string }
export type Gate = { kind: 'ses-verified'; stack: string; identities: string[] } | { kind: 'indexes-active'; stack: string; tables: string[] };
export interface PreflightReport { changedStacks: string[]; appOnly: boolean; findings: Finding[]; gates: Gate[] }

/** Property changes that make CloudFormation replace these types (the subset that matters for stateful resources). */
const REPLACEMENT_PROPERTIES: Record<string, string[]> = {
  'AWS::DynamoDB::Table': ['TableName', 'KeySchema'],
  'AWS::S3::Bucket': ['BucketName'],
  'AWS::SQS::Queue': ['QueueName', 'FifoQueue'],
  'AWS::KMS::Key': ['KeySpec', 'KeyUsage', 'MultiRegion'],
  'AWS::Cognito::UserPool': ['UsernameAttributes', 'AliasAttributes', 'UsernameConfiguration', 'Schema'],
  'AWS::SES::EmailIdentity': ['EmailIdentity'],
};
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
};
const DNS_TYPES = new Set(['AWS::Route53::RecordSet', 'AWS::Route53::RecordSetGroup', 'AWS::Route53::HostedZone']);
const IGNORED_TYPES = new Set(['AWS::CDK::Metadata']);
const RESOURCE_FIELDS = ['Type', 'Properties', 'DeletionPolicy', 'UpdateReplacePolicy', 'Condition', 'DependsOn'];
const TEMPLATE_SECTIONS = ['Outputs', 'Conditions', 'Mappings', 'Transform', 'Description', 'Metadata'];

const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item);
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const at = (value: any, path: string) => path.split('.').reduce((item, key) => item?.[key], value);
const resourcesOf = (template: CfnTemplate | null) => Object.fromEntries(Object.entries(template?.Resources ?? {}).filter(([, resource]) => !IGNORED_TYPES.has(resource.Type)));
const exportsOf = (template: CfnTemplate | null) => new Map(Object.values(template?.Outputs ?? {}).filter(output => output.Export).map(output => [typeof output.Export!.Name === 'string' ? output.Export!.Name : canonical(output.Export!.Name), canonical(output.Value)]));
const indexesOf = (table: CfnResource) => new Map<string, any>((table.Properties?.GlobalSecondaryIndexes ?? []).map((index: any) => [index.IndexName, index]));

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
  let resourceChanges = 0, newIndexes = 0;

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
    for (const id of new Set([...Object.keys(before), ...Object.keys(after), ...stackMarkers.keys()])) {
      const old = before[id], next = after[id], marker = stackMarkers.get(id);
      if (!old && !next) continue;
      if (old && next && !marker && RESOURCE_FIELDS.every(field => same(old[field], next[field]))) continue;
      changed.add(stack.name);
      resourceChanges += 1;
      const type = (next ?? old)!.Type;
      const removed = !next;
      const replaced = !!old && !!next && (old.Type !== next.Type || marker?.impact === 'replace' || marker?.impact === 'may be replaced'
        || (REPLACEMENT_PROPERTIES[old.Type] ?? []).some(property => !same(old.Properties?.[property], next.Properties?.[property])));
      const entry = protectedEntry(stack.name, id, (old ?? next)!);
      if (entry && old && (removed || replaced || marker?.impact === 'destroy' || marker?.impact === 'orphan')) {
        add('blocked', 'protected-resource', stack.name, `protected ${entry.id} would be ${removed ? 'deleted' : 'replaced'}`, id);
      } else if (entry && next && (next.DeletionPolicy !== 'Retain' || next.UpdateReplacePolicy !== 'Retain')) {
        add('blocked', 'protected-retain', stack.name, `protected ${entry.id} must keep DeletionPolicy and UpdateReplacePolicy Retain`, id);
      } else if (!entry && old?.DeletionPolicy === 'Retain' && (removed || replaced)) {
        add('owner', 'retained-resource', stack.name, `retained ${type} would be ${removed ? 'removed' : 'replaced'} and the old one orphaned`, id);
      }
      if (type.startsWith('AWS::Cognito::')) {
        add('owner', 'cognito', stack.name, `Cognito setting changes (${type})`, id);
        if (type === 'AWS::Cognito::UserPool') poolChanged = true;
        const immutable = old && next ? (COGNITO_IMMUTABLE[type] ?? []).filter(property => !same(old.Properties?.[property], next.Properties?.[property])) : [];
        if (immutable.length) add('blocked', 'cognito-immutable', stack.name, `${immutable.join(', ')} cannot change on an existing ${type}`, id);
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
        newIndexes += [...nextIndexes.keys()].filter(name => !oldIndexes.has(name)).length;
      }
    }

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
    if (!changed.has(stack.name)) continue;
    if (role !== 'App') add('owner', `${role.toLowerCase()}-stack`, stack.name, `${role} stack changes need the owner's approval of the saved diff`);
    if (role === 'Data' && stack.before) gates.push({ kind: 'indexes-active', stack: stack.name, tables: Object.keys(before).filter(id => before[id].Type === 'AWS::DynamoDB::Table') });
    if (role === 'Identity' && poolChanged) {
      const identities = Object.values(before).filter(resource => resource.Type === 'AWS::SES::EmailIdentity').map(resource => String(resource.Properties?.EmailIdentity));
      if (identities.length) gates.push({ kind: 'ses-verified', stack: stack.name, identities });
      else add('blocked', 'ses-first', stack.name, 'the SES identity must be deployed (and verified) in an earlier Identity deploy than the user pool');
    }
  }

  if (newIndexes > 1) add('blocked', 'gsi-count', '*', `${newIndexes} new GSIs: at most one new GSI per deploy`);
  if (newIndexes === 1 && resourceChanges > 1) add('blocked', 'gsi-alone', '*', 'a deploy that adds a GSI must contain no other resource change');
  for (const problem of input.dependencyProblems ?? []) add('blocked', 'stack-dependencies', '*', problem);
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

export interface Approval { reviewed?: string; ownerApproved?: string; allowDomainChange?: boolean }
export interface Decision { deploy: boolean; requireApproval: 'never' | 'broadening'; reasons: string[] }

/** Applies §8.0's approval rules to a preflight report and the sha256 of the saved diff. */
export function decide(report: PreflightReport, diffSha: string, approval: Approval): Decision {
  const reasons: string[] = [];
  const has = (severity: Severity) => report.findings.some(finding => finding.severity === severity);
  const owner = approval.ownerApproved === diffSha;
  const reviewed = owner || approval.reviewed === diffSha;
  if (report.changedStacks.length === 0) reasons.push('no stack has changes: nothing to deploy');
  for (const finding of report.findings.filter(item => item.severity === 'blocked')) reasons.push(`blocked: ${finding.stack}${finding.logicalId ? `/${finding.logicalId}` : ''}: ${finding.message}`);
  if (approval.ownerApproved && !owner) reasons.push('--owner-approved does not match the sha256 of the saved diff');
  if (approval.reviewed && approval.reviewed !== diffSha) reasons.push('--reviewed does not match the sha256 of the saved diff');
  if (has('domain') && !(owner && approval.allowDomainChange)) reasons.push('the domain context changes: only the owner may deploy it, with --owner-approved <sha> --allow-domain-change');
  if (has('owner') && !owner) reasons.push('owner approval of the saved diff is required: --owner-approved <sha>');
  if (!reviewed) reasons.push('a reviewer must approve the saved diff: --reviewed <sha>');
  return { deploy: reasons.length === 0, requireApproval: report.appOnly ? 'never' : 'broadening', reasons };
}
