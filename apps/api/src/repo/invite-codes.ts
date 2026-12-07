import { ConditionalCheckFailedException, DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { inviteCodeHash, normaliseInviteCode } from '../identity/invite-codes.js';

/**
 * Invite-code items in the Ledger (plan §4.5 "Invite codes", ADR-0019): `INVCODE#<sha256>` / `CODE`, with the uses
 * left and the expiry. This is the storage layer of PR-14 (`src/repo`, where key strings may be written), so the
 * trigger and the operator script compose no key themselves.
 *
 * Rebase point (PR-14): `inviteCodeKey` becomes `keys.inviteCode` from `./keys.ts`, which builds the same key
 * (`INVCODE#<hex sha256>` / `CODE`), so stored codes stay valid; the `ttl` attribute is the table's TTL attribute.
 */

/** The item key. */
export const inviteCodeKey = (hash: string) => ({ pk: `INVCODE#${hash}`, sk: 'CODE' });

/** Expired codes stay readable for this long (operator audit), then the table's TTL removes them. */
export const INVITE_CODE_TTL_GRACE_DAYS = 30;
const LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/;

export interface InviteCodeItem {
  pk: string; sk: string; object: 'invite_code';
  /** Uses left; the trigger decrements it conditionally. */
  uses_left: number;
  /** Epoch seconds: the code is refused from this instant. */
  expires_at: number;
  ttl: number;
  created_at: string;
  /** An operator note such as `pilot-wave-1`: never a name or an address. */
  label?: string;
  /** Set by the trigger: the Cognito user names (generated IDs) that took a use, and the last use. */
  consumers?: string[];
  last_used_at?: string;
  /** Set by `invite-codes revoke`. */
  revoked_at?: string;
}

export function inviteCodeItem(input: { code: string; uses: number; expiresAt: Date; now: Date; label?: string }): InviteCodeItem {
  const code = normaliseInviteCode(input.code);
  if (!code) throw new Error('not an invite code');
  if (!Number.isInteger(input.uses) || input.uses < 1 || input.uses > 100) throw new Error('uses must be an integer from 1 to 100');
  if (!(input.expiresAt.getTime() > input.now.getTime())) throw new Error('the expiry must be in the future');
  if (input.label !== undefined && !LABEL.test(input.label)) throw new Error('label must be 1-40 lowercase letters, digits, dot, underscore or hyphen (no names or addresses)');
  const expiresAt = Math.floor(input.expiresAt.getTime() / 1000);
  return {
    ...inviteCodeKey(inviteCodeHash(code)), object: 'invite_code', uses_left: input.uses, expires_at: expiresAt,
    ttl: expiresAt + INVITE_CODE_TTL_GRACE_DAYS * 86_400, created_at: input.now.toISOString(),
    ...(input.label !== undefined ? { label: input.label } : {}),
  };
}

/**
 * The conditional decrement of one use (DynamoDB `UpdateItem` input without the table name). It fails, with
 * `ConditionalCheckFailedException`, when the code does not exist, has no use left or has expired, or when this sign-up
 * already took its use: `consumer` is the Cognito user name of the sign-up (a generated ID, never the address), so a
 * retried invocation (Cognito retries a slow trigger, the SDK retries a lost answer) recognises its own use instead of
 * taking a second one or refusing the user. The failed item comes back to tell the two apart.
 */
export function consumeInviteCodeUpdate(hash: string, now: Date, consumer: string) {
  return {
    Key: { pk: { S: inviteCodeKey(hash).pk }, sk: { S: 'CODE' } },
    UpdateExpression: 'SET uses_left = uses_left - :one, last_used_at = :used ADD consumers :consumers',
    ConditionExpression: 'uses_left >= :one AND expires_at > :now AND NOT contains(consumers, :consumer)',
    ExpressionAttributeValues: {
      ':one': { N: '1' }, ':now': { N: String(Math.floor(now.getTime() / 1000)) }, ':used': { S: now.toISOString() },
      ':consumers': { SS: [consumer] }, ':consumer': { S: consumer },
    },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
  };
}

/**
 * Short timeouts and one retry keep the call inside Cognito's 5-second trigger limit. `throwOnRequestTimeout`: without
 * it the SDK only logs a stalled request and never retries it.
 */
export const INVITE_CODE_CLIENT_CONFIG = { maxAttempts: 2, requestHandler: { connectionTimeout: 1000, requestTimeout: 1500, throwOnRequestTimeout: true } } as const;

/** The decrement against the Ledger; the trigger's role may update `INVCODE#` items only (infra/src/identity-stack.ts). */
export function dynamoInviteCodes(tableName: string, client: Pick<DynamoDBClient, 'send'> = new DynamoDBClient(INVITE_CODE_CLIENT_CONFIG)) {
  return async (hash: string, now: Date, consumer: string): Promise<boolean> => {
    try {
      await client.send(new UpdateItemCommand({ TableName: tableName, ...consumeInviteCodeUpdate(hash, now, consumer) }));
      return true;
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException || (error as { name?: string }).name === 'ConditionalCheckFailedException')) throw error;
      return (error as ConditionalCheckFailedException).Item?.consumers?.SS?.includes(consumer) ?? false;
    }
  };
}
