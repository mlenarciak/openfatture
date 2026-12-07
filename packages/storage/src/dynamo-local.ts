import { randomUUID } from 'node:crypto';
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { LEDGER_INDEXES } from './port.js';

/** The environment variable that points tests and local runs at DynamoDB Local (`http://127.0.0.1:8000` in CI). */
export const DYNAMODB_ENDPOINT_ENV = 'OPENFATTURE_DYNAMODB_ENDPOINT';

/**
 * Creates a throw-away table shaped like the Ledger, both reserved indexes included, on DynamoDB Local. Tests and
 * local runs only: the real table is CDK's (infra/src/data-stack.ts), and credentials here are dummies.
 */
export async function createLocalLedger(endpoint: string) {
  const client = new DynamoDBClient({ endpoint, region: 'eu-south-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
  const table = `ledger-${randomUUID()}`;
  const S = 'S' as const;
  await client.send(new CreateTableCommand({
    TableName: table, BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: ['pk', 'sk', ...Object.values(LEDGER_INDEXES).flatMap(index => [index.pk, index.sk])].map(AttributeName => ({ AttributeName, AttributeType: S })),
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
    GlobalSecondaryIndexes: Object.entries(LEDGER_INDEXES).map(([IndexName, index]) => ({
      IndexName, KeySchema: [{ AttributeName: index.pk, KeyType: 'HASH' as const }, { AttributeName: index.sk, KeyType: 'RANGE' as const }],
      Projection: index.projection === 'keys' ? { ProjectionType: 'KEYS_ONLY' as const } : index.projection === 'all' ? { ProjectionType: 'ALL' as const } : { ProjectionType: 'INCLUDE' as const, NonKeyAttributes: [...index.projection] },
    })),
  }));
  return { client, table, drop: async () => { await client.send(new DeleteTableCommand({ TableName: table })); client.destroy(); } };
}
