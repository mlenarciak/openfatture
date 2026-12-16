import type { FastifyRequest } from 'fastify';
import { ProblemError } from './errors/problem.js';

/** Check the version inside the write's retry loop. Only strong ETags match (RFC 9110 §13.1.1). */
export function matches(request: FastifyRequest, record: { readonly version: number }) {
  const header = request.headers['if-match'];
  if (header === undefined) return;
  const tags = String(header).split(',').map(tag => tag.trim());
  if (!tags.includes('*') && !tags.includes(`"${record.version}"`)) throw new ProblemError('precondition_failed');
}
