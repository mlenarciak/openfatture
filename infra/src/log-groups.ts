/**
 * Which CloudWatch Logs log groups may use the DataKey (ARCH-08, plan §4.6, ADR-0027).
 *
 * The key lives in the Data stack and the log groups live in the stacks that write them, under names that
 * CloudFormation generates from the stack name (`Openfatture-prod-App-ApiLogs3D05D88B-…`). Referencing their ARNs
 * from the key policy would add a Data → App edge (a cross-stack cycle), and fixing their names would replace
 * retained log groups. A name pattern needs neither: every stack is named `Openfatture-<stage>-<Role>`, so every
 * generated log-group name, and every implicit Lambda group (`/aws/lambda/<generated function name>`), starts
 * with the same prefix. DataStack and ApplicationStack refuse other stack names, and infra/test/log-groups.test.ts
 * checks every log group of every stack against the pattern.
 */
export type Stage = 'dev' | 'prod';

/** The prefix every stack name, and so every CloudFormation-generated physical name, starts with. */
export const stackPrefix = (stage: Stage): string => `Openfatture-${stage}-`;

/** Log-group names (glob patterns, as in the `log-group:` part of an ARN) that may use the DataKey. */
export function dataKeyLogGroupNamePatterns(stage: Stage): string[] {
  return [`${stackPrefix(stage)}*`, `/aws/lambda/${stackPrefix(stage)}*`];
}

/** Throws unless a stack that owns or admits DataKey-encrypted log groups carries the stage prefix. */
export function assertStackPrefix(stackName: string, stage: Stage, what: string): void {
  if (!stackName.startsWith(stackPrefix(stage))) {
    throw new Error(`${what} ${stackName} must be named ${stackPrefix(stage)}<Role> for stage ${stage}: the DataKey admits log groups by that prefix (ADR-0027)`);
  }
}

const glob = (part: string) => new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's');
const arnParts = (value: string) => { const parts = value.split(':'); return parts.length < 6 ? undefined : [...parts.slice(0, 5), parts.slice(5).join(':')]; };

/** IAM `ArnLike`: each of the six colon-delimited parts matches separately, case-sensitively, with `*` and `?`. */
export function arnLike(pattern: string, arn: string): boolean {
  const want = arnParts(pattern), got = arnParts(arn);
  return !!want && !!got && want.every((part, index) => glob(part).test(got[index]!));
}
