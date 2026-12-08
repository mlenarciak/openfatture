import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildApp } from './app.js';
import { artifactsFromEnv } from './artifacts.js';
import { ProviderWorker } from './handlers/provider-worker.js';
import { memoryWorkerArtifacts } from './provider-artifacts.js';
import { JobStore, kvFromEnv, storageFromEnv } from './repo/index.js';

// Local and self-hosted: the fatturapa worker runs in process (hosted, it is a separate Lambda with no data access),
// and so does the provider worker (PR-35), on the API's own store: a job `send` commits runs at once, and a job that
// waits comes back after its delay (hosted: the stream router, the Outbox and the provider worker Lambda).
const kv = kvFromEnv();
const artifacts = artifactsFromEnv();
const timers = new Set<NodeJS.Timeout>();
const worker: ProviderWorker = new ProviderWorker({
  jobs: new JobStore(kv), artifacts: memoryWorkerArtifacts(artifacts),
  requeue: async (key, delaySeconds) => { const timer = setTimeout(() => { timers.delete(timer); run(key); }, delaySeconds * 1000); timer.unref(); timers.add(timer); },
  log: entry => app.log.info(entry),
});
const run = (key: Parameters<ProviderWorker['run']>[0]) => { worker.run(key).catch((error: unknown) => app.log.error({ msg: 'worker.run_failed', error: error instanceof Error ? error.name : 'Error' })); };
const app = buildApp({ logger: true, fatturapaWorker: handle, storage: storageFromEnv(process.env, undefined, kv), artifacts, dispatchJob: key => setImmediate(() => run(key)) });
await app.listen({ port: Number(process.env.API_PORT || process.env.PORT || 3001), host: process.env.HOST ?? '127.0.0.1' });
