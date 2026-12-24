import { ConditionalCheckFailedException, DynamoDBClient, PutItemCommand, QueryCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { INVITE_CODE_CLIENT_CONFIG } from './invite-codes.js';
import { consentPartition, identityKeys as keys } from './identity-keys.js';

/**
 * Acceptance records of the legal texts (plan §2.1.1, §5.6, PR-24): which version of the terms of service a user
 * accepted and of the privacy notice they acknowledged, when, and how. One item per user, document and version:
 * `CONSENT#<sub>` / `<document>#<version>`, written once (the first acceptance of a version is the one kept).
 *
 * The partition is not `USER#<sub>` on purpose: the pre-sign-up trigger writes these items, and IAM can confine a role
 * to a partition-key prefix only (`dynamodb:LeadingKeys`), so with `CONSENT#` it can never write a `USER#` membership.
 * The keys come from PR-14's key builders (`keys.consent` and `consentPartition` in `./identity-keys.ts`).
 */
/**
 * `terms`: the terms of service (with the DPA, their annex); `privacy`: the privacy notice; `onerous_clauses`: the
 * separate, specific approval of the terms' onerous clauses (arts. 1341-1342 c.c., terms §15), per terms version.
 */
export const CONSENT_DOCUMENTS = ['terms', 'privacy', 'onerous_clauses'] as const;
export type ConsentDocument = typeof CONSENT_DOCUMENTS[number];
/** A version is the date its text was published (legal/legal.json). */
export const LEGAL_VERSION = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const ROME_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });
/**
 * The Europe/Rome civil date of an instant (`YYYY-MM-DD`), the rule of `todayInRome` in @openfatture/domain, kept
 * here so that the pre-sign-up trigger's bundle does not take the domain package. A text's version is the civil date
 * it is published, so no acceptance can be of a version dated after the day it was given.
 */
export const romeDate = (instant: Date) => ROME_DAY.format(instant);
/** `sign_up`: declared in `SignUp` and recorded by the pre-sign-up trigger; `api`: `POST /v1/me/consents`. */
export type ConsentSource = 'sign_up' | 'api';

export interface ConsentRecord {
  document: ConsentDocument;
  version: string;
  /** ISO 8601 instant. */
  accepted_at: string;
  source: ConsentSource;
  /** HMAC-SHA256 (hex) of the client IP address with the consent IP key; absent at sign-up, where Cognito gives none. */
  ip_hash?: string;
}

/** The subject is a Cognito `sub` (UUID) or another opaque subject, never an email address (`keys.consent` checks it). */
export function consentKey(subject: string, document: ConsentDocument, version: string) {
  if (!(CONSENT_DOCUMENTS as readonly string[]).includes(document) || !LEGAL_VERSION.test(version)) throw new Error('Invalid consent document or version');
  return keys.consent(subject, document, version);
}

export interface ConsentStore {
  /** Records each acceptance unless that version is already recorded for the user (the first one stays). */
  record(subject: string, records: readonly ConsentRecord[]): Promise<void>;
  /** Every acceptance of the user, oldest version first per document. */
  list(subject: string): Promise<ConsentRecord[]>;
}

const RECORD_FIELDS = ['document', 'version', 'accepted_at', 'source', 'ip_hash'] as const;
const copy = (record: ConsentRecord): ConsentRecord => Object.fromEntries(RECORD_FIELDS.filter(field => record[field] !== undefined).map(field => [field, record[field]])) as unknown as ConsentRecord;

/** In-memory store for tests and local development. */
export class MemoryConsents implements ConsentStore {
  readonly items = new Map<string, ConsentRecord>();
  async record(subject: string, records: readonly ConsentRecord[]) {
    for (const record of records) {
      const { pk, sk } = consentKey(subject, record.document, record.version);
      if (!this.items.has(`${pk}|${sk}`)) this.items.set(`${pk}|${sk}`, copy(record));
    }
  }
  async list(subject: string) {
    const prefix = `${consentPartition(subject)}|`;
    return [...this.items].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([, record]) => copy(record));
  }
}

/** The conditional put of one acceptance (DynamoDB `PutItem` input without the table name). */
export function consentPut(subject: string, record: ConsentRecord) {
  const item: Record<string, AttributeValue> = { ...Object.fromEntries(Object.entries(consentKey(subject, record.document, record.version)).map(([name, value]) => [name, { S: value }])), object: { S: 'consent' } };
  for (const field of RECORD_FIELDS) if (record[field] !== undefined) item[field] = { S: record[field] };
  return { Item: item, ConditionExpression: 'attribute_not_exists(pk)' };
}

const isConditionFailure = (error: unknown) => error instanceof ConditionalCheckFailedException || (error as { name?: string }).name === 'ConditionalCheckFailedException';

/** Acceptance records in the Ledger. The trigger's role may only `PutItem` `CONSENT#` items (infra/src/identity-stack.ts). */
export function dynamoConsents(tableName: string, client: Pick<DynamoDBClient, 'send'> = new DynamoDBClient({})): ConsentStore {
  return {
    async record(subject, records) {
      await Promise.all(records.map(async record => {
        try { await client.send(new PutItemCommand({ TableName: tableName, ...consentPut(subject, record) })); }
        catch (error) { if (!isConditionFailure(error)) throw error; }
      }));
    },
    async list(subject) {
      const records: ConsentRecord[] = [];
      let cursor: Record<string, AttributeValue> | undefined;
      do {
        const page = await client.send(new QueryCommand({
          TableName: tableName, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: consentPartition(subject) } },
          ConsistentRead: true, ExclusiveStartKey: cursor,
        }));
        for (const item of page.Items ?? []) {
          const record = Object.fromEntries(RECORD_FIELDS.filter(field => item[field]?.S !== undefined).map(field => [field, item[field]!.S])) as unknown as ConsentRecord;
          if ((CONSENT_DOCUMENTS as readonly string[]).includes(record.document) && LEGAL_VERSION.test(record.version)) records.push(record);
        }
        cursor = page.LastEvaluatedKey;
      } while (cursor);
      return records;
    },
  };
}

/** The pre-sign-up trigger's store: the trigger's short SDK timeouts (`INVITE_CODE_CLIENT_CONFIG`), within Cognito's 5 s. */
export const dynamoTriggerConsents = (tableName: string) => dynamoConsents(tableName, new DynamoDBClient(INVITE_CODE_CLIENT_CONFIG));
