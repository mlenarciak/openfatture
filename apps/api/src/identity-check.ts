import { createHash } from 'node:crypto';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { z } from 'zod';
import { type ReviewFile, verificationId } from './review-files.js';

export const providerSession = z.string().regex(/^vs_[a-zA-Z0-9]{6,80}$/);
export const IDENTITY_NOTICE = 'selfie-v1';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const captureUrl = z.string().max(2048).regex(/^https:\/\/verify\.stripe\.com\/start\/[A-Za-z0-9_=-]+(?:#[A-Za-z0-9_=-]+)?$/);
const base = { request: verificationId, correlation: digest };
const session = { ...base, session: providerSession };
const proofs = { ...session, evidence: digest };
export const identityResult = z.discriminatedUnion('status', [
  z.strictObject({ ...session, status: z.literal('capture'), url: captureUrl }),
  z.strictObject({ ...session, status: z.literal('processing') }),
  z.strictObject({ ...proofs, status: z.literal('verified') }),
  z.strictObject({ ...base, session: providerSession.optional(), status: z.literal('mismatch'), evidence: digest }),
]);
export type IdentityInput = {
  action: 'check'; request: string; correlation: string; holder: string; file: ReviewFile;
  expires: string; session?: string;
};
export interface IdentityService {
  check(input: IdentityInput): Promise<unknown>;
  erase(request: string, session: string): Promise<void>;
}
export const fingerprint = (...values: string[]) => createHash('sha256').update(values.join('\0'), 'utf8').digest('hex');
export const normalName = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toUpperCase();

/** Internal, synchronous invocation of one immutable worker version. No provider tokens in the API. */
export function identityService(arn: string, client = new LambdaClient({ maxAttempts: 1 })): IdentityService {
  if (!/^arn:aws:lambda:eu-south-1:\d{12}:function:openfatture-(?:prod|dev)-identity-check:[1-9]\d*$/.test(arn)) {
    throw new Error('Unpinned verification worker');
  }
  async function call(input: IdentityInput | { action: 'erase'; request: string; session: string }) {
    const result = await client.send(new InvokeCommand({ FunctionName: arn, InvocationType: 'RequestResponse',
      Payload: Buffer.from(JSON.stringify(input)) }), { abortSignal: AbortSignal.timeout(input.action === 'erase' ? 4000 : 18_000) });
    if (result.StatusCode !== 200 || result.FunctionError || !result.Payload || result.Payload.length > 4096) {
      throw new Error('Identity check unavailable');
    }
    return JSON.parse(Buffer.from(result.Payload).toString('utf8')) as unknown;
  }
  return {
    check: call,
    async erase(request, id) {
      const result = z.strictObject({ redaction_requested: z.literal(true) }).safeParse(await call({ action: 'erase', request, session: id }));
      if (!result.success) throw new Error('Identity erasure pending');
    },
  };
}
