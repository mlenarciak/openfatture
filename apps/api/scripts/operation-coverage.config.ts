import { defineConfig } from 'vitest/config';

// Opt in on a full API run. A single filtered test should never have to visit the whole contract.
export default defineConfig({
  test: { globalSetup: './test/support/operation-report.ts', setupFiles: './test/support/operation-trace.ts' },
});
