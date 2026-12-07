import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { FatturapaWorker, WorkerRequest, WorkerResponse } from '@openfatture/fatturapa-worker/contract';
import { ProblemError } from './errors/problem.js';

/** Seconds a client waits before retrying when the worker is busy (its reserved concurrency is full) or missing. */
export const WORKER_RETRY_AFTER_SECONDS = 5;

/**
 * The hosted worker (plan §5.1, SEC-12): a synchronous Lambda invoke of the one function the API's role may invoke.
 * Lambda's own refusals become problems: a throttle (the 20 reserved executions are busy) is retryable, a request
 * over the 6 MB invoke limit is the caller's 413. Any other failure is an internal error that names only its type.
 */
export function lambdaWorker(functionName: string, client = new LambdaClient({ maxAttempts: 2 })): FatturapaWorker {
  return async request => {
    let output;
    try {
      output = await client.send(new InvokeCommand({ FunctionName: functionName, Payload: Buffer.from(JSON.stringify(request)) }));
    } catch (error) {
      const name = (error as Error).name;
      if (name === 'TooManyRequestsException') throw new ProblemError('service_unavailable', { headers: { 'Retry-After': String(WORKER_RETRY_AFTER_SECONDS) } });
      if (name === 'RequestTooLargeException') throw new ProblemError('payload_too_large');
      throw new Error(`fatturapa worker invoke failed (${name})`);
    }
    if (output.FunctionError) throw new Error(`fatturapa worker failed (${output.FunctionError})`);
    return JSON.parse(Buffer.from(output.Payload ?? new Uint8Array()).toString('utf8')) as WorkerResponse;
  };
}

/**
 * Calls the worker. Without one (a deployment that configured none) the route is unavailable; a failure is rethrown
 * as an error that carries only its type, so no document text reaches the request log.
 */
export async function callWorker(worker: FatturapaWorker | undefined, request: WorkerRequest): Promise<WorkerResponse> {
  if (!worker) throw new ProblemError('service_unavailable', { headers: { 'Retry-After': String(WORKER_RETRY_AFTER_SECONDS) } });
  try {
    return await worker(request);
  } catch (error) {
    if (error instanceof ProblemError) throw error;
    throw new Error(`fatturapa worker failed (${error instanceof Error ? error.name : typeof error})`);
  }
}
