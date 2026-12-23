import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UnitOfWorkConflict, type Repository, type RequestLease, type StoredResult } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { idempotencyKey } from './companies.js';
import { ProblemError } from './errors/problem.js';

export const retryHeader = { 'idempotency-key': z.string().optional() };

const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const busy = () => new ProblemError('idempotency_request_in_progress', { headers: { 'Retry-After': '1' } });

/** Call after the route has authenticated and checked its grants, before reapplying If-Match.
 * A retry uses the original version even if this very operation advanced it. The URL comes from
 * a route constant plus validated IDs. Query spelling and display language are immaterial. */
export async function once<T>(
  repository: Repository, now: () => Date, request: FastifyRequest, access: CompanyAccess, path: string,
  execute: (lease?: RequestLease) => Promise<T>, replay: (entry: StoredResult) => Promise<T>,
): Promise<T> {
  const key = idempotencyKey(request);
  if (!key) return execute();
  const principal = access.principal;
  const actor = principal.type === 'session' ? principal.subject : principal.keyId;
  const keyDigest = digest([access.scope.account, principal.type, actor, key]);
  const fingerprint = digest([request.body ?? null, request.headers['if-match'] ?? null]);
  const outcome = await repository.requests.acquire(access.scope, path, keyDigest, fingerprint, now().getTime());
  if (outcome.state === 'different') throw new ProblemError('idempotency_key_reused');
  if (outcome.state === 'busy') throw busy();
  if (outcome.state === 'done') return replay(outcome.result);
  try {
    return await execute(outcome.lease);
  } catch (error) {
    // Cleanup is conditional on the fence. A storage outage here is bounded by the lease.
    await outcome.lease.release().catch(() => undefined);
    if (error instanceof UnitOfWorkConflict && error.labels.includes('idempotency')) throw busy();
    throw error;
  }
}
