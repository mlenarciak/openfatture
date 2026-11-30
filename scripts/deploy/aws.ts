import { execFileSync } from 'node:child_process';
import type { CfnTemplate, Gate } from './preflight.js';

/** Read-only AWS queries the deploy tooling needs. Never reads secret values. */
export interface AwsReader {
  /** sts get-caller-identity. */
  caller(): { account: string; arn: string };
  deployedStack(name: string): { template: CfnTemplate; status: string; terminationProtection: boolean } | null;
  listImports(exportName: string): string[];
  physicalId(stack: string, logicalId: string): string;
  table(name: string): { status: string; indexes: Array<{ name: string; status: string }> };
  sendingVerified(identity: string): boolean;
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
      return { status: table.TableStatus, indexes: (table.GlobalSecondaryIndexes ?? []).map((index: any) => ({ name: index.IndexName, status: index.IndexStatus })) };
    },
    sendingVerified: identity => json(['sesv2', 'get-email-identity', '--email-identity', identity]).VerifiedForSendingStatus === true,
  };
}

/** Deploy-time gates (§4.7, §8.0): SES verified before an Identity-pool deploy; every index ACTIVE before a Data deploy. */
export function gateProblems(gates: Gate[], aws: AwsReader): string[] {
  const problems: string[] = [];
  for (const gate of gates) {
    if (gate.kind === 'ses-verified') {
      for (const identity of gate.identities) if (!aws.sendingVerified(identity)) problems.push(`SES identity ${identity} is not VerifiedForSendingStatus=true yet; deploy the user pool later`);
    } else {
      for (const logicalId of gate.tables) {
        const table = aws.table(aws.physicalId(gate.stack, logicalId));
        if (table.status !== 'ACTIVE') problems.push(`table ${logicalId} is ${table.status}, not ACTIVE`);
        for (const index of table.indexes) if (index.status !== 'ACTIVE') problems.push(`GSI ${index.name} on ${logicalId} is ${index.status}: the next Data deploy waits until it is ACTIVE`);
      }
    }
  }
  return problems;
}

/** Stack states from which a deploy is safe to start. */
export function unstableStatus(status: string): boolean {
  return /_IN_PROGRESS$|_FAILED$|^ROLLBACK_COMPLETE$/.test(status);
}
