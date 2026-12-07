/**
 * The repository layer (plan §4.5, §5.1): everything above the key-value port that knows keys, tenants and items.
 * Handlers receive a `TenantScope` from authentication and call these functions; they never build keys or reach
 * the store directly.
 */
import { randomBytes } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { MemoryKV, type Item, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { CursorCodec, listPage, type ListPage, type ListRequest } from './cursor.js';
import { accountSchema, companySchema, entityOf, fiscalProfileRecordSchema, type Account, type Company, type FiscalProfileRecord } from './entities.js';
import { keys, readable, type PartitionType } from './keys.js';
import { assertIssued, OBJECT_ID, owns, type AccountScope, type TenantScope } from './scope.js';
import { UnitOfWork, type Actor, type Administration, type UnitOfWorkOptions } from './unit-of-work.js';

export * from './cursor.js';
export * from './entities.js';
export * from './guards.js';
export * from './keys.js';
export * from './outbox.js';
export * from './scope.js';
export * from './ttl.js';
export * from './unit-of-work.js';

/**
 * Reads and writes for a tenant scope. The key-value store stays private: every read goes through the owner check,
 * and every write through a unit of work bound to the scope.
 */
export class Repository {
  readonly #kv: KeyValueStore;
  readonly #options: Omit<UnitOfWorkOptions, 'administer'>;
  /** Options for every unit of work (clock, IDs); a capability is never one of them, only per unit. */
  constructor(kv: KeyValueStore, options: Omit<UnitOfWorkOptions, 'administer'> = {}) {
    this.#kv = kv;
    const { administer: _ignored, ...rest } = options as UnitOfWorkOptions;
    this.#options = rest;
  }

  /**
   * AP1: a strongly consistent read of an item the scope owns. Another tenant's, account's or mode's item is not
   * found, exactly like a missing one, so the API answers 404 and never 403 (§5.1).
   */
  async read(scope: AccountScope | TenantScope, key: { pk: string; sk: string }): Promise<Item | undefined> {
    assertIssued(scope);
    if (!readable(scope, key)) return undefined;
    const item = await this.#kv.get(key);
    return item && owns(scope, item) ? item : undefined;
  }

  /** An object of the mode partition by its prefixed ID; a malformed ID is not found without a read. */
  async entity(scope: TenantScope, type: PartitionType, id: string): Promise<Item | undefined> {
    return typeof id === 'string' && OBJECT_ID.test(id) ? this.read(scope, keys.entity(scope, type, id)) : undefined;
  }

  async account(scope: AccountScope | TenantScope): Promise<Account | undefined> {
    const item = await this.read(scope, keys.account(scope));
    return item && entityOf(accountSchema, item);
  }

  async company(scope: TenantScope): Promise<Company | undefined> {
    const item = await this.read(scope, keys.company(scope));
    return item && entityOf(companySchema, item);
  }

  /** The fiscal profile of the scope's mode. */
  async profile(scope: TenantScope): Promise<FiscalProfileRecord | undefined> {
    const item = await this.read(scope, keys.profile(scope));
    return item && entityOf(fiscalProfileRecordSchema, item);
  }

  /**
   * The idempotency record of a request (§2.2): it carries no tenant stamp, but its key holds the company and mode.
   * A unit of work writes it with the response; the lease that precedes it is no business operation, so PR-36 adds
   * its own write method here (the lint rule keeps the store private to this layer).
   */
  idempotencyRecord(scope: TenantScope, method: string, path: string, idempotencyKey: string): Promise<Item | undefined> {
    assertIssued(scope);
    return this.#kv.get(keys.idempotency(scope, method, path, idempotencyKey));
  }

  /** One page of a list of the scope (cursor.ts). */
  list(codec: CursorCodec, request: ListRequest): Promise<ListPage> { return listPage(this.#kv, codec, request); }

  /** A unit of work of the scope; `administer` only after the handler's role check (§5.2, unit-of-work.ts). */
  unitOfWork(scope: TenantScope, actor: Actor, options: { administer?: Administration } = {}): UnitOfWork {
    return new UnitOfWork(this.#kv, scope, actor, { ...this.#options, administer: options.administer });
  }
}

export interface Storage { readonly repository: Repository; readonly cursors: () => Promise<CursorCodec> }

/**
 * The storage of a deployment: DynamoDB when `TABLE_NAME` is set, otherwise memory (tests and local development).
 * The cursor key comes from `CURSOR_HMAC_SECRET_ARN` (Secrets Manager, read once per container). Locally, without
 * it, a random key per process is used, so cursors do not survive a restart; in production the ARN is required.
 */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env, readSecret = secretsManagerReader): Storage {
  const production = env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
  if (production && !env.TABLE_NAME) throw new Error('TABLE_NAME is required in production');
  const kv = env.TABLE_NAME ? new DynamoKV({ table: env.TABLE_NAME }) : new MemoryKV();
  let codec: Promise<CursorCodec> | undefined;
  const cursors = () => codec ??= (async () => {
    if (env.CURSOR_HMAC_SECRET_ARN) return new CursorCodec(await readSecret(env.CURSOR_HMAC_SECRET_ARN));
    if (production) throw new Error('CURSOR_HMAC_SECRET_ARN is required in production');
    return new CursorCodec(randomBytes(32));
  })().catch(error => { codec = undefined; throw error; });
  return { repository: new Repository(kv), cursors };
}

async function secretsManagerReader(arn: string): Promise<string> {
  const client = new SecretsManagerClient({});
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    if (!SecretString) throw new Error('The cursor secret has no string value');
    return SecretString;
  } finally { client.destroy(); }
}
