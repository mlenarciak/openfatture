import { execFileSync } from 'node:child_process';
import { arnLike } from '../../infra/src/log-groups.js';
import type { CfnTemplate, Gate } from './preflight.js';

/** Read-only AWS queries the deploy tooling needs. Never reads secret values. */
export interface AwsReader {
  /** sts get-caller-identity. */
  caller(): { account: string; arn: string };
  deployedStack(name: string): { template: CfnTemplate; status: string; terminationProtection: boolean } | null;
  listImports(exportName: string): string[];
  physicalId(stack: string, logicalId: string): string;
  table(name: string): { status: string; indexes: Array<{ name: string; status: string; backfilling?: boolean }> };
  sendingVerified(identity: string): boolean;
  /** kms describe-key: the key's ARN. */
  keyArn(keyId: string): string;
  /** logs describe-log-groups: names of the log groups whose `kmsKeyId` is this key (metadata only, never log events). */
  logGroupsUsingKey(keyArn: string): string[];
  /** sesv2 get-email-identity; null when SES has no such identity. */
  emailIdentity(identity: string): EmailIdentityStatus | null;
  /** route53 list-resource-record-sets: the zone already has a record set of this name (FQDN) and type. */
  recordSetExists(hostedZoneId: string, name: string, type: string): boolean;
  /** apigateway get-account: the Region's CloudWatch Logs role for API Gateway, when one is set. */
  apiGatewayLoggingRole(): string | undefined;
}

export type CliRunner = (args: string[]) => string;

/** The AWS CLI, with credentials from the caller's environment (AWS_PROFILE etc.). */
export function awsCli(region: string, bin = process.env.OPENFATTURE_AWS_CLI ?? 'aws'): CliRunner {
  return args => execFileSync(bin, [...args, '--region', region, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

const missing = (error: unknown) => /does not exist|not imported|NotFoundException/i.test(String((error as { stderr?: unknown }).stderr ?? error));

export function awsReader(run: CliRunner): AwsReader {
  const json = (args: string[]) => JSON.parse(run(args) || '{}');
  return {
    caller() {
      const identity = json(['sts', 'get-caller-identity']);
      return { account: String(identity.Account), arn: String(identity.Arn) };
    },
    deployedStack(name) {
      try {
        const stack = json(['cloudformation', 'describe-stacks', '--stack-name', name]).Stacks[0];
        const body = json(['cloudformation', 'get-template', '--stack-name', name, '--template-stage', 'Original']).TemplateBody;
        return { status: stack.StackStatus as string, terminationProtection: stack.EnableTerminationProtection === true, template: typeof body === 'string' ? JSON.parse(body) : body };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    listImports(exportName) {
      try { return json(['cloudformation', 'list-imports', '--export-name', exportName]).Imports ?? []; } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
    physicalId: (stack, logicalId) => json(['cloudformation', 'describe-stack-resource', '--stack-name', stack, '--logical-resource-id', logicalId]).StackResourceDetail.PhysicalResourceId,
    table(name) {
      const table = json(['dynamodb', 'describe-table', '--table-name', name]).Table;
      return { status: table.TableStatus, indexes: (table.GlobalSecondaryIndexes ?? []).map((index: any) => ({ name: index.IndexName, status: index.IndexStatus, ...(typeof index.Backfilling === 'boolean' ? { backfilling: index.Backfilling } : {}) })) };
    },
    sendingVerified: identity => emailIdentityStatus(run, identity)?.verifiedForSending === true,
    keyArn: keyId => String(json(['kms', 'describe-key', '--key-id', keyId]).KeyMetadata.Arn),
    logGroupsUsingKey: keyArn => (json(['logs', 'describe-log-groups']).logGroups ?? []).filter((group: any) => group.kmsKeyId === keyArn).map((group: any) => String(group.logGroupName)),
    emailIdentity: identity => emailIdentityStatus(run, identity),
    recordSetExists(hostedZoneId, name, type) {
      const first = json(['route53', 'list-resource-record-sets', '--hosted-zone-id', hostedZoneId, '--start-record-name', name, '--start-record-type', type, '--max-items', '1']).ResourceRecordSets?.[0];
      const fqdn = (value: string) => `${value.toLowerCase().replace(/\.$/, '')}.`;
      return !!first && fqdn(String(first.Name)) === fqdn(name) && first.Type === type;
    },
    apiGatewayLoggingRole: () => json(['apigateway', 'get-account']).cloudwatchRoleArn || undefined,
  };
}

/** What SES reports for an email identity (`sesv2 get-email-identity`), or null when it does not exist. */
export interface EmailIdentityStatus { verifiedForSending: boolean; dkim: string; mailFromDomain?: string; mailFrom: string; configurationSet?: string }

export function emailIdentityStatus(run: CliRunner, identity: string): EmailIdentityStatus | null {
  let found;
  try { found = JSON.parse(run(['sesv2', 'get-email-identity', '--email-identity', identity]) || '{}'); } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  return {
    verifiedForSending: found.VerifiedForSendingStatus === true,
    dkim: String(found.DkimAttributes?.Status ?? 'NOT_STARTED'),
    ...(found.MailFromAttributes?.MailFromDomain ? { mailFromDomain: String(found.MailFromAttributes.MailFromDomain) } : {}),
    mailFrom: String(found.MailFromAttributes?.MailFromDomainStatus ?? 'NOT_CONFIGURED'),
    ...(found.ConfigurationSetName ? { configurationSet: String(found.ConfigurationSetName) } : {}),
  };
}

/** Confirmed subscriptions of an SNS topic (`sns get-topic-attributes`), or null when the topic does not exist. */
export function topicSubscriptions(run: CliRunner, topicArn: string): number | null {
  try { return Number(JSON.parse(run(['sns', 'get-topic-attributes', '--topic-arn', topicArn]) || '{}').Attributes?.SubscriptionsConfirmed ?? 0); } catch (error) {
    if (/^NotFound/.test(awsErrorCode(error))) return null;
    throw error;
  }
}

/** A key-policy value built from pseudo parameters (`Fn::Join` of strings and `Ref AWS::…`); undefined otherwise. */
function resolvePseudo(value: unknown, pseudo: Record<string, string>): string | undefined {
  if (typeof value === 'string') return value;
  const node = value as Record<string, any> | null;
  if (node && typeof node.Ref === 'string') return pseudo[node.Ref];
  if (node && Array.isArray(node['Fn::Join']) && Array.isArray(node['Fn::Join'][1])) {
    const parts = (node['Fn::Join'][1] as unknown[]).map(part => resolvePseudo(part, pseudo));
    return parts.every(part => part !== undefined) ? parts.join(String(node['Fn::Join'][0])) : undefined;
  }
  return undefined;
}

/**
 * Deploy-time gates (§4.7, §8.0): SES verified before an Identity-pool deploy; every index ACTIVE before a Data
 * deploy and before a grant on an index; before a key-policy change, every log group already encrypted with the key
 * still admitted (ADR-0027); and before a REST stage starts access logging, the Region's API Gateway CloudWatch Logs
 * role set (PR-10).
 */
export function gateProblems(gates: Gate[], aws: AwsReader): string[] {
  const problems: string[] = [];
  for (const gate of gates) {
    if (gate.kind === 'ses-verified') {
      for (const identity of gate.identities) if (!aws.sendingVerified(identity)) problems.push(`SES identity ${identity} is not VerifiedForSendingStatus=true yet; deploy the user pool later`);
    } else if (gate.kind === 'key-log-groups') {
      for (const key of gate.keys) {
        if (key.admits === 'all') continue;
        const keyArn = aws.keyArn(aws.physicalId(gate.stack, key.logicalId));
        const [, partition = '', , region = '', account = ''] = keyArn.split(':');
        const patterns = key.admits.map(pattern => resolvePseudo(pattern, { 'AWS::Partition': partition, 'AWS::Region': region, 'AWS::AccountId': account }));
        if (patterns.some(pattern => pattern === undefined)) { problems.push(`cannot resolve the CloudWatch Logs condition of ${key.logicalId} to check the log groups that use it`); continue; }
        for (const name of aws.logGroupsUsingKey(keyArn)) {
          if (!patterns.some(pattern => arnLike(pattern!, `arn:${partition}:logs:${region}:${account}:log-group:${name}`))) {
            problems.push(`log group ${name} is encrypted with ${key.logicalId}, but the new key policy refuses it: it would stop ingesting and its events would become unreadable. Stop and ask the owner (ADR-0027)`);
          }
        }
      }
    } else if (gate.kind === 'apigateway-logging-role') {
      if (!aws.apiGatewayLoggingRole()) problems.push(`${gate.stack}: API Gateway has no CloudWatch Logs role in this Region (apigateway get-account shows no cloudwatchRoleArn), so the REST stage's access logs would fail the deploy. It is an account-wide setting shared with other workloads: the owner sets it once (infra/README.md#public-v1-api), never this stack`);
    } else {
      const deployed = aws.deployedStack(gate.stack)?.template;
      for (const logicalId of gate.tables) {
        const table = aws.table(aws.physicalId(gate.stack, logicalId));
        if (table.status !== 'ACTIVE') problems.push(`table ${logicalId} is ${table.status}, not ACTIVE`);
        // An index the deployed template does not declare is what a rolled-back index deploy leaves behind.
        const declared = [deployed?.Resources?.[logicalId]?.Properties?.GlobalSecondaryIndexes ?? []].flat().map((index: any) => index?.IndexName);
        for (const index of table.indexes) {
          if (index.status === 'DELETING') problems.push(`GSI ${index.name} on ${logicalId} is DELETING: this deploy waits until describe-table no longer lists it`);
          else if (deployed && !declared.includes(index.name)) problems.push(`GSI ${index.name} on ${logicalId} is not declared by the deployed template: a rolled-back index deploy left it half-created, and the owner deletes it by hand first (infra/README.md#ledger-table)`);
          else if (index.status !== 'ACTIVE') problems.push(`GSI ${index.name} on ${logicalId} is ${index.status}: this deploy waits until it is ACTIVE (npx tsx scripts/wait-gsi-active.ts ${index.name})`);
        }
      }
    }
  }
  return problems;
}

/** The error code of a failed AWS CLI call (`An error occurred (Code) when calling ...`), or the error's own code. */
export function awsErrorCode(error: unknown): string {
  const stderr = String((error as { stderr?: unknown }).stderr ?? '');
  return /An error occurred \(([^)]+)\)/.exec(stderr)?.[1] ?? String((error as NodeJS.ErrnoException).code ?? (error as Error).message ?? error);
}

/** Stack states from which a deploy is safe to start. */
export function unstableStatus(status: string): boolean {
  return /_IN_PROGRESS$|_FAILED$|^ROLLBACK_COMPLETE$/.test(status);
}
