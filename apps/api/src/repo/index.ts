/**
 * The repository layer (plan §4.5, §5.1): everything above the key-value port that knows keys, tenants and items.
 * Handlers receive a `TenantScope` from authentication and call these functions; they never build keys or reach
 * the store directly.
 */
import { activeDirectBinding } from './sdi-binding.js';
import { randomBytes } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { MemoryKV, type Item, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { CursorCodec, listPage, type ListPage, type ListRequest } from './cursor.js';
import {
  accountMemberSchema, accountSchema, apiKeyLookupSchema, companyMemberSchema, companySchema, entityOf, fiscalProfileRecordSchema, membershipSchema,
  type Account, type AccountRole, type ApiKeyLookup, type Company, type CompanyRole, type FiscalProfileRecord, type Membership,
} from './entities.js';
import { ACCOUNT_COMPANY_PREFIX, accountCreationGuardKey, accountPartition, creationIdempotencyKey, MEMBERSHIP_PREFIX, userPartition, type CreationOwner } from './creation-keys.js';
import { RequestLog } from './request-log.js';
import { RequestLeases } from './request-leases.js';
import { keys, readable, type PartitionType } from './keys.js';
import { ACCOUNT_ID, assertIssued, COMPANY_ID, OBJECT_ID, owns, type AccountScope, type TenantScope } from './scope.js';
import { readAttempts, transmissionOf, type StoredAttempt } from './transmissions.js';
import { CredentialReader } from './credentials.js';
import { TeamReader } from './team.js';
import { UnitOfWork, type Actor, type Administration, type UnitOfWorkOptions } from './unit-of-work.js';

export * from './creation-keys.js';
export * from './cursor.js';
export * from './customers.js';
export * from './entities.js';
export * from './guards.js';
export * from './invoices.js';
export * from './keys.js';
export type { RequestLease, StoredResult } from './request-leases.js';
export * from './outbox.js';
export * from './scope.js';
export * from './sdi-binding.js';
export * from './vat-review.js';
export * from './transmissions.js';
export * from './team.js';
export * from './credentials.js';
export * from './credential-policy.js';
export * from './ttl.js';
export * from './unit-of-work.js';

/**
 * Reads and writes for a tenant scope. The key-value store stays private: every read goes through the owner check,
 * and business writes through a unit of work bound to the scope. Authentication, request leases and
 * optional diagnostics use separate, limited writers.
 */
export class Repository {
  readonly #kv: KeyValueStore;
  readonly team: TeamReader;
  readonly credentials: CredentialReader;
  readonly requests: RequestLeases;
  readonly requestLog: RequestLog;
  readonly #options: Omit<UnitOfWorkOptions, 'administer' | 'sandbox'>;
  /** Options for every unit of work (clock, IDs); a capability or the sandbox flag is never one of them, only per unit. */
  constructor(kv: KeyValueStore, options: Omit<UnitOfWorkOptions, 'administer' | 'sandbox'> = {}) {
    this.#kv = kv;
    this.team = new TeamReader(kv);
    this.credentials = new CredentialReader(kv);
    this.requests = new RequestLeases(kv);
    this.requestLog = new RequestLog(kv);
    const { administer: _ignored, sandbox: _sandbox, ...rest } = options as UnitOfWorkOptions;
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

  directBinding(scope: TenantScope) { return activeDirectBinding(this, this.#kv, scope); }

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

  /**
   * The idempotency record of a request that creates its company (`POST /v1/companies`): per user, or per account and
   * mode for an account key. Like `idempotencyRecord`, it carries no tenant stamp; its key holds the owner.
   */
  creationRecord(owner: CreationOwner, method: string, path: string, idempotencyKey: string): Promise<Item | undefined> {
    return this.#kv.get(creationIdempotencyKey(owner, method, path, idempotencyKey));
  }

  /** AP11: the transmission attempts of an invoice of the scope, in order (PR-35). */
  async transmissions(scope: TenantScope, invoice: string): Promise<StoredAttempt[]> {
    assertIssued(scope);
    return (await readAttempts(this.#kv, scope, invoice)).filter(item => owns(scope, item)).map(transmissionOf);
  }

  /** One page of a list of the scope (cursor.ts). */
  list(codec: CursorCodec, request: ListRequest): Promise<ListPage> { return listPage(this.#kv, codec, request); }

  // Reads before a scope exists (ADR-0006 seams, PR-25): for the authentication layer (src/v1/auth.ts) only, which
  // builds the scope from what they return.

  /**
   * A company's metadata by ID, before any scope exists: the authentication layer takes the company's account from
   * here, never from a membership or an account link. The item must carry the shared stamp of its own account.
   */
  async companyRecord(companyId: string): Promise<Company | undefined> {
    if (typeof companyId !== 'string' || !COMPANY_ID.test(companyId)) return undefined;
    const item = await this.#kv.get(keys.company({ company: companyId } as TenantScope));
    if (!item || typeof item.account !== 'string' || !ACCOUNT_ID.test(item.account)) return undefined;
    const stamp = item.tenant as Record<string, unknown> | undefined;
    if (!stamp || Object.keys(stamp).sort().join() !== 'account,company,mode' || stamp.account !== item.account || stamp.company !== companyId || stamp.mode !== 'shared') return undefined;
    const company = entityOf(companySchema, item);
    return company.id === companyId ? company : undefined;
  }

  /** The lookup item of an API key by the sha256 of its secret (AP14), before any scope exists. */
  async apiKeyLookup(secretSha256: string): Promise<ApiKeyLookup | undefined> {
    const item = await this.#kv.get(keys.apiKeyLookup(secretSha256));
    return item && entityOf(apiKeyLookupSchema, item);
  }

  /** The memberships of a user, accounts and companies (AP16), oldest key first; at most 1,000. */
  async memberships(subject: string): Promise<Membership[]> {
    const found: Membership[] = [];
    for (let after: Record<string, string> | undefined; found.length < 1000;) {
      const page = await this.#kv.query({ pk: userPartition(subject), sk: { prefix: MEMBERSHIP_PREFIX }, limit: 100, consistent: true, ...(after ? { after } : {}) });
      // `/v1` memberships only: the legacy `/api` store (PR-57 removes it) keeps `MEMBERSHIP#<tenant>` items here too.
      found.push(...page.items.filter(item => /^MEMBERSHIP#(ACC|CMP)#/.test(item.sk)).map(item => entityOf(membershipSchema, item)));
      if (!page.next) break;
      after = page.next;
    }
    return found;
  }

  /** Strongly consistent account links for the company switcher and inherited administration. */
  async portfolio(scope: AccountScope): Promise<string[]> {
    assertIssued(scope);
    const ids: string[] = [];
    for (let after: Record<string, string> | undefined; ids.length < 1000;) {
      const page = await this.#kv.query({ pk: accountPartition(scope), sk: { prefix: ACCOUNT_COMPANY_PREFIX }, limit: 100, consistent: true, ...(after ? { after } : {}) });
      for (const row of page.items) {
        if (owns(scope, row) && typeof row.company === 'string' && COMPANY_ID.test(row.company) && row.sk === ACCOUNT_COMPANY_PREFIX + row.company) ids.push(row.company);
      }
      if (!page.next) break;
      after = page.next;
    }
    return ids;
  }

  /** The account a user's first creation made, while its guard lasts (`USER#<sub>`/`OWNED_ACCOUNT`); for the auth layer. */
  async accountCreationGuard(subject: string): Promise<{ account?: string } | undefined> {
    const item = await this.#kv.get(accountCreationGuardKey(subject));
    return item ? { ...(typeof item.account === 'string' ? { account: item.account } : {}) } : undefined;
  }

  /** A person's role in the scope's company, or `undefined` when they are no member of it. */
  async companyRole(scope: TenantScope, subject: string): Promise<CompanyRole | undefined> {
    return (await this.companyMember(scope, subject))?.role;
  }

  /** Effective authority always comes from the direct row. Expiry is independent of DynamoDB cleanup. */
  async companyMember(scope: TenantScope, subject: string) {
    const member = await this.storedCompanyMember(scope, subject);
    if (member?.access_expires_at && Date.parse(member.access_expires_at) <= (this.#options.clock ?? Date.now)()) return undefined;
    return member;
  }

  /** Team administration can still renew or remove a lapsed grant. Never use this for authentication. */
  async storedCompanyMember(scope: TenantScope, subject: string) {
    const item = await this.read(scope, keys.companyMember(scope, subject));
    const member = item && entityOf(companyMemberSchema, item);
    return member?.subject === subject ? member : undefined;
  }

  /** A person's account role, or `undefined`. */
  async accountRole(scope: AccountScope | TenantScope, subject: string): Promise<AccountRole | undefined> {
    const item = await this.read(scope, keys.accountMember(scope, subject));
    return item && entityOf(accountMemberSchema, item).role;
  }

  /**
   * AP15: one page of an account's companies, by company ID (creation order). Each link is followed to the company's
   * metadata, which must name the same account; a link without one is skipped.
   */
  async accountCompanies(codec: CursorCodec, scope: AccountScope, request: { limit: number; cursor?: string }): Promise<{ companies: Company[]; has_more: boolean; next_cursor: string | null }> {
    const page = await listPage(this.#kv, codec, { binding: { list: 'companies', scope, filters: {} }, query: { pk: accountPartition(scope), sk: { prefix: ACCOUNT_COMPANY_PREFIX } }, ...request });
    const companies = await Promise.all(page.items.map(item => this.companyRecord(String(item.company))));
    return { companies: companies.filter((company): company is Company => company?.account === scope.account), has_more: page.has_more, next_cursor: page.next_cursor };
  }

  /**
   * A unit of work of the scope; `administer` only after the handler's role check (§5.2, unit-of-work.ts), `sandbox`
   * only for a test scope of a company whose metadata says `sandbox_only` (the commit checks it again).
   */
  unitOfWork(scope: TenantScope, actor: Actor, options: { administer?: Administration; sandbox?: boolean } = {}): UnitOfWork {
    return new UnitOfWork(this.#kv, scope, actor, { ...this.#options, administer: options.administer, ...(options.sandbox ? { sandbox: true } : {}) });
  }
}

export interface Storage { readonly repository: Repository; readonly cursors: () => Promise<CursorCodec> }

/**
 * The storage of a deployment: DynamoDB when `TABLE_NAME` is set, otherwise memory (tests and local development).
 * The cursor key comes from `CURSOR_HMAC_SECRET_ARN` (Secrets Manager, read once per container). Locally, without
 * it, a random key per process is used, so cursors do not survive a restart; in production the ARN is required.
 */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env, readSecret = secretsManagerReader, store: KeyValueStore = kvFromEnv(env)): Storage {
  const production = env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
  const kv = store;
  let codec: Promise<CursorCodec> | undefined;
  const cursors = () => codec ??= (async () => {
    if (env.CURSOR_HMAC_SECRET_ARN) return new CursorCodec(await readSecret(env.CURSOR_HMAC_SECRET_ARN));
    if (production) throw new Error('CURSOR_HMAC_SECRET_ARN is required in production');
    return new CursorCodec(randomBytes(32));
  })().catch(error => { codec = undefined; throw error; });
  return { repository: new Repository(kv), cursors };
}

/**
 * The key-value store of a deployment: DynamoDB when `TABLE_NAME` is set, otherwise memory. A local or self-hosted API
 * that runs the provider worker in process gives both the same store (src/server.ts).
 */
export function kvFromEnv(env: NodeJS.ProcessEnv = process.env): KeyValueStore {
  if ((env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME)) && !env.TABLE_NAME) throw new Error('TABLE_NAME is required in production');
  return env.TABLE_NAME ? new DynamoKV({ table: env.TABLE_NAME }) : new MemoryKV();
}

async function secretsManagerReader(arn: string): Promise<string> {
  const client = new SecretsManagerClient({});
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    if (!SecretString) throw new Error('The cursor secret has no string value');
    return SecretString;
  } finally { client.destroy(); }
}
