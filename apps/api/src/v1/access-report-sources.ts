import type { Item, Key } from '@openfatture/storage';
import { ZodError } from 'zod';
import {
  accessQuery, accountMemberSchema, companyMemberSchema, entityOf, invitationSchema, keyOf, keys, type AccessSource,
  type AccountScope, type Storage, type TenantScope,
} from '../repo/index.js';
import { installationOf } from '../repo/installations.js';
import { endpoint } from '../repo/webhooks.js';
import { ProblemError } from './errors/problem.js';

export const tooLarge = () => new ProblemError('access_report_too_large');
export const changed = () => new ProblemError('access_changed');
export type AccessReview = {
  account: AccountScope;
  company: TenantScope;
  modes: TenantScope[];
  accountKeys: boolean;
  reviewer: string;
};

// No secondary indexes or unbounded fan-out. The cross-mode read needs independently authorized scopes.
// Do not use any of the parsed rows as responses. The outward projection is an explicit allowlist.
export async function collect(storage: Storage, review: AccessReview) {
  const codec = await storage.cursors();
  const repo = storage.repository;
  let rows = 0;
  let bytes = 0;
  async function load<T>(scope: AccountScope | TenantScope, source: AccessSource, parse: (item: Item) => T | undefined) {
    const values: T[] = [];
    let cursor: string | null = null;
    const query = accessQuery(scope, source);
    const binding = { list: 'access_report', scope, filters: { prefix: query.sk.prefix } };
    do {
      const page = await repo.list(codec, { query, binding, consistent: true,
        limit: 100, ...(cursor ? { cursor } : {}) });
      for (const item of page.items) {
        bytes += Buffer.byteLength(JSON.stringify(item));
        if (++rows > 5000 || bytes > 12 * 1024 * 1024) throw tooLarge();
        try {
          const value = parse(item);
          if (!value) throw changed();
          values.push(value);
        } catch (error) {
          if (error instanceof ZodError) throw changed();
          throw error;
        }
      }
      cursor = page.next_cursor;
    } while (cursor);
    return values;
  }
  function check(item: Item, expected: Key) {
    if (item.sk !== expected.sk || item.pk !== expected.pk) throw changed();
  }
  const { account, company, modes } = review;
  const [accounts, members, invitations] = await Promise.all([
    load(account, 'members', item => {
      const row = entityOf(accountMemberSchema, item);
      check(item, keys.accountMember(account, row.subject));
      return row;
    }),
    load(company, 'members', item => {
      const row = entityOf(companyMemberSchema, item);
      check(item, keys.companyMember(company, row.subject));
      return row;
    }),
    load(company, 'invitations', item => {
      const row = entityOf(invitationSchema, item);
      check(item, keys.invitation(company, row.email));
      if (row.company !== company.company) throw changed();
      return row;
    }),
  ]);
  const [credentials, accountCredentials] = await Promise.all([
    load(company, 'keys', item => keyOf(company, item)),
    review.accountKeys ? load(account, 'keys', item => keyOf(account, item)) : [],
  ]);
  const partitions = await Promise.all(modes.map(async scope => {
    const [apps, hooks] = await Promise.all([
      load(scope, 'installations', item => installationOf(scope, item)),
      load(scope, 'webhooks', item => endpoint(scope, item)),
    ]);
    return { scope, apps, hooks };
  }));
  return { accounts, members, invitations, credentials, accountCredentials, partitions };
}
export type Sources = Awaited<ReturnType<typeof collect>>;
