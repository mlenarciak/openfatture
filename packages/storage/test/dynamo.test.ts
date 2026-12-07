import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DynamoKV } from '../src/dynamo.js';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '../src/dynamo-local.js';
import { kvContract } from './contract.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];

// CI runs DynamoDB Local as a service container (.github/workflows/check.yml); there the suite must never be skipped.
it.runIf(process.env.CI === 'true')(`${DYNAMODB_ENDPOINT_ENV} is set in CI`, () => expect(endpoint).toBeTruthy());

describe.skipIf(!endpoint)('DynamoKV on DynamoDB Local', () => {
  let ledger: Awaited<ReturnType<typeof createLocalLedger>>;
  beforeAll(async () => { ledger = await createLocalLedger(endpoint!); });
  afterAll(async () => ledger?.drop());
  kvContract('DynamoKV (DynamoDB Local)', clock => new DynamoKV({ table: ledger.table, client: ledger.client, clock: () => clock.now }));
});
