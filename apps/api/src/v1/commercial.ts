import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type CompanyFiscalProfile, issuerIdentitySchema, italianAddressSchema, reaSchema } from '@openfatture/domain';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import type { invoiceRoutes } from './invoices.js';

export type PrepareSale = ReturnType<typeof invoiceRoutes>['prepareSale'];
export const actorSchema = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
export function author({ actor }: Pick<CompanyAccess, 'actor'>) {
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  return { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
}
export function digestOf(value: unknown) {
  return sha256(canonical(JSON.parse(JSON.stringify(value))));
}

// Keep the identity printed on a commercial document. Do not copy the full fiscal profile.
export const seller = z.object({
  identity: z.object({ ...issuerIdentitySchema.shape, name: z.object({
    denomination: z.string().optional(), first_name: z.string().optional(), last_name: z.string().optional(), title: z.string().optional(),
  }) }),
  seat: z.object(italianAddressSchema.shape), rea: z.object(reaSchema.shape).optional(),
  tax_regime: z.enum(['RF01', 'RF19']),
});
export const sellerOf = (profile: CompanyFiscalProfile) => seller.parse(profile);

export function nextPage(request: FastifyRequest, reply: FastifyReply, cursor: string | null) {
  if (!cursor) return;
  const url = new URL(request.url, 'https://api.openfatture.com');
  url.searchParams.set('cursor', cursor);
  reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
}
