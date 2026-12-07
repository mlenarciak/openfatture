/**
 * How the worker is bundled for Lambda, shared by the App stack (infra/src/fatturapa-worker.ts) and the bundle test,
 * so the tested bundle is built exactly as the deployed one:
 * - ES modules with code splitting. `@openfatture/fatturapa` loads libxml2-wasm lazily (`import()`), and libxml2-wasm
 *   initialises its WebAssembly with a top-level `await`; without splitting, esbuild inlines the dynamic import into
 *   a lazy wrapper that never settles. With splitting it stays a native `import()` of its own chunk.
 * - The vendored XSDs embedded as bytes (`lambda.ts`), so nothing is read from disk at run time.
 * - Deterministic: no source map and paths relative to the repository, so the same commit gives the same bytes (and
 *   the same asset hash) on every machine. Not minified, so stack traces stay readable without a source map.
 */
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

export const WORKER_ENTRY = fileURLToPath(new URL('./lambda.ts', import.meta.url));
/** The Lambda handler setting for the bundle: `index.mjs`, export `handler`. */
export const WORKER_HANDLER = 'index.handler';

/** Writes the bundle into `outdir`: `index.mjs` and its chunks. */
export function bundleWorker(outdir: string): void {
  buildSync({
    absWorkingDir: fileURLToPath(new URL('../../..', import.meta.url)), entryPoints: { index: WORKER_ENTRY }, outdir,
    bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', outExtension: { '.js': '.mjs' }, chunkNames: 'chunk-[hash]',
    loader: { '.xsd': 'binary' }, logLevel: 'warning',
  });
}
