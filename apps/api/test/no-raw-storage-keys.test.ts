import { afterAll, describe, expect, it } from 'vitest';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import rule from '../eslint-rules/no-raw-storage-keys.js';

RuleTester.describe = describe;
RuleTester.it = it;
// RuleTester reads these hooks at run time; the type declarations list only describe and it.
Object.assign(RuleTester, { afterAll });
const tester = new RuleTester({ languageOptions: { parser: tsParser } });
const errors = (...messageIds: string[]) => messageIds.map(messageId => ({ messageId }));

tester.run('no-raw-storage-keys', rule, {
  valid: [
    "const item = await repository.entity(scope, 'INV', id);",
    "import { keys } from '../repo/index.js'; uow.put({ ...keys.entity(scope, 'CUS', id), name });",
    "const header = 'OpenFatture-Company'; const hash = '#main'; const css = 'a#b';",
    "const tag = `Bearer ${token}`; const query = { limit: 25, cursor };",
    "import { MemoryKV } from '@openfatture/storage';",
    { code: 'const scope = tenantScope({ account, company, mode });', options: [{ allowScopeConstruction: true }] },
    "const kvStore = 1; const label = 'Fattura#1';",
  ],
  invalid: [
    { code: "import { ScanCommand } from 'x'; await client.send(new ScanCommand({ TableName }));", errors: errors('scan', 'scan') },
    { code: 'for await (const page of paginateScan(config, input)) {}', errors: errors('scan') },
    { code: "await client.send(new ExecuteStatementCommand({ Statement: 'SELECT * FROM t' }));", errors: errors('scan') },
    { code: "const pk = 'CMP#' + company;", errors: errors('keyLiteral') },
    { code: 'const key = `INV#${id}`;', errors: errors('keyLiteral') },
    { code: "await kv.get({ pk: partition, sk: 'META' });", errors: errors('keyAttribute', 'keyAttribute') },
    { code: "const item = { 'gsi1pk': x, gsi2sk: y };", errors: errors('keyAttribute', 'keyAttribute') },
    { code: "import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';", errors: errors('directAccess') },
    { code: "const { DynamoKV } = await import('@openfatture/storage/dynamo');", errors: errors('directAccess') },
    { code: "import { ScanCommand as List } from 'x';", errors: errors('scan') },
    { code: 'const key = `${tenant}:INV#${id}`;', errors: errors('keyLiteral') },
    { code: "key.pk = partition; item['gsi1sk'] = sort;", errors: errors('keyAttribute', 'keyAttribute') },
    { code: "const key = { ['sk']: sort };", errors: errors('keyAttribute') },
    { code: "export * from '@aws-sdk/client-dynamodb'; export { DynamoKV } from '@openfatture/storage/dynamo';", errors: errors('directAccess', 'directAccess') },
    { code: "const sdk = require('@aws-sdk/lib-dynamodb'); import ddb = require('aws-sdk');", errors: errors('directAccess', 'directAccess') },
    { code: 'const { DynamoDBStreamsClient } = await import(`@aws-sdk/client-dynamodb-streams`);', errors: errors('directAccess') },
    { code: 'const store = storage.repository.kv;', errors: errors('directAccess') },
    { code: 'const scope = tenantScope({ account, company, mode }); const owner = accountScope(account);', errors: errors('scope', 'scope') },
    { code: "import { tenantScope as make } from '../repo/index.js'; repo.accountScope(id);", errors: errors('scope', 'scope') },
    { code: 'const scope = { account, company, mode } as TenantScope; const owner = <AccountScope>raw;', errors: errors('scope', 'scope') },
    { code: "const store = uow['kv']; const { kv } = storage;", errors: errors('directAccess', 'directAccess') },
    { code: "const module = await import('@openfatture/' + 'storage/dynamo'); await import(`${base}/dynamo`);", errors: errors('directAccess', 'directAccess') },
  ],
});

// It lints the whole API with ESLint: seconds on a loaded host, so it gets more than the default 5.
it('the API passes the rule outside the repository and the legacy store, which are the only exemptions', { timeout: 60_000 }, async () => {
  const eslint = new ESLint({ cwd: new URL('..', import.meta.url).pathname });
  const results = await eslint.lintFiles(['src/**/*.ts', 'scripts/**/*.ts']);
  expect(results.flatMap(result => result.messages.map(message => `${result.filePath}:${message.line} ${message.message}`))).toEqual([]);
  expect(await eslint.isPathIgnored('src/repo/keys.ts')).toBe(true);
  expect(await eslint.isPathIgnored('src/store.ts')).toBe(true);
  expect(await eslint.isPathIgnored('src/v1/index.ts')).toBe(false);
  expect(await eslint.isPathIgnored('src/handlers/router.ts')).toBe(false);
  // Only the authentication module builds tenant scopes.
  const [handler] = await eslint.lintText('tenantScope({ account, company, mode });', { filePath: 'src/v1/invoices.ts' });
  expect(handler!.messages.map(message => message.messageId)).toEqual(['scope']);
  const [auth] = await eslint.lintText('tenantScope({ account, company, mode });', { filePath: 'src/v1/auth.ts' });
  expect(auth!.messages).toEqual([]);
});
