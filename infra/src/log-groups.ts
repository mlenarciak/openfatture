/**
 * Which CloudWatch Logs log groups may use the DataKey (ARCH-08, plan §4.6, ADR-0027).
 *
 * The key lives in the Data stack and the log groups live in the stacks that write them, under names that
 * CloudFormation generates from the stack name (`Openfatture-prod-App-ApiLogs3D05D88B-…`). Referencing their ARNs
 * from the key policy would add a Data → App edge (a cross-stack cycle), and fixing their names would replace
 * retained log groups. A name pattern needs neither: every stack is named `Openfatture-<stage>-<Role>`, so every
 * generated log-group name, and every implicit Lambda group (`/aws/lambda/<generated function name>`), starts
 * with the same prefix. infra/test/log-groups.test.ts checks every log group of every stack against it.
 */
export type Stage = 'dev' | 'prod';

/** The prefix every stack name, and so every CloudFormation-generated physical name, starts with. */
export const stackPrefix = (stage: Stage): string => `Openfatture-${stage}-`;

/** Log-group names (glob patterns, as in the `log-group:` part of an ARN) that may use the DataKey. */
export function dataKeyLogGroupNamePatterns(stage: Stage): string[] {
  return [`${stackPrefix(stage)}*`, `/aws/lambda/${stackPrefix(stage)}*`];
}
