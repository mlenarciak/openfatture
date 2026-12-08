/**
 * How the provider worker is bundled for Lambda, shared by the App stack (infra/src/events.ts), `npm run build` and
 * the bundle test, as the fatturapa worker's (apps/fatturapa-worker/src/bundle.ts): ES modules with code splitting,
 * because libxml2-wasm initialises with a top-level `await` behind a lazy `import()`; the XSDs embedded as bytes;
 * deterministic (no source map, paths relative to the repository), so the same commit gives the same asset hash. The
 * AWS SDK's CommonJS modules get a `require` from `createRequire`, which an ES module bundle has no other way to get.
 */
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

export const PROVIDER_WORKER_ENTRY = fileURLToPath(new URL('./provider-worker-lambda.ts', import.meta.url));
/** The Lambda handler setting for the bundle: `index.mjs`, export `handler`. */
export const PROVIDER_WORKER_HANDLER = 'index.handler';

/** Writes the bundle into `outdir`: `index.mjs` and its chunks. */
export function bundleProviderWorker(outdir: string): void {
  buildSync({
    absWorkingDir: fileURLToPath(new URL('../../../..', import.meta.url)), entryPoints: { index: PROVIDER_WORKER_ENTRY }, outdir,
    bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', outExtension: { '.js': '.mjs' }, chunkNames: 'chunk-[hash]',
    mainFields: ['module', 'main'], loader: { '.xsd': 'binary' }, logLevel: 'warning',
    banner: { js: "import { createRequire as __providerWorkerRequire } from 'node:module'; const require = __providerWorkerRequire(import.meta.url);" },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) bundleProviderWorker(process.argv[2] ?? 'dist/provider-worker');
