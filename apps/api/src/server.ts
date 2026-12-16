import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildApp } from './app.js';
import { artifactsFromEnv } from './artifacts.js';
import { ProviderWorker } from './handlers/provider-worker.js';
import { memoryWorkerArtifacts } from './provider-artifacts.js';
import { JobStore, kvFromEnv, storageFromEnv } from './repo/index.js';
import { MemoryStore } from './store.js';
import { viesClient } from './vies.js';

// Local and self-hosted: the fatturapa worker runs in process (hosted, it is a separate Lambda with no data access),
// and so does the provider worker (PR-35), on the API's own store: a job `send` commits runs at once, and a job that
// waits comes back after its delay (hosted: the stream router, the Outbox and the provider worker Lambda).
// The local pilot is disposable even in a checkout with storage, Cognito or Lambda settings.
// Never pass a pasted test VAT number to the EU service.
const pilot = process.argv.includes('--pilot');
const env: NodeJS.ProcessEnv = pilot ? { AUTH_MODE: 'demo' } : process.env;
const kv = kvFromEnv(env);
const artifacts = artifactsFromEnv(env);
const timers = new Set<NodeJS.Timeout>();
const worker: ProviderWorker = new ProviderWorker({
  jobs: new JobStore(kv), artifacts: memoryWorkerArtifacts(artifacts),
  requeue: async (key, delaySeconds) => { const timer = setTimeout(() => { timers.delete(timer); run(key); }, delaySeconds * 1000); timer.unref(); timers.add(timer); },
  log: entry => app.log.info(entry),
});
const run = (key: Parameters<ProviderWorker['run']>[0]) => { worker.run(key).catch((error: unknown) => app.log.error({ msg: 'worker.run_failed', error: error instanceof Error ? error.name : 'Error' })); };
const app = buildApp({
  env, logger: !pilot, fatturapaWorker: handle, storage: storageFromEnv(env, undefined, kv), artifacts,
  dispatchJob: key => setImmediate(() => run(key)),
  ...(pilot ? { localPilot: true, store: new MemoryStore(), vies: viesClient({ fetch: async () => { throw new Error('VIES offline in the local pilot'); } }) } : {}),
});
const address = await app.listen({ port: Number(process.env.API_PORT || env.PORT || 3001), host: env.HOST ?? '127.0.0.1' });
if (pilot) console.info('OpenFatture local pilot (memory only, offline VIES)', address);
