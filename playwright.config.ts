import { defineConfig, devices } from '@playwright/test';

// E2E_WEB_PORT / E2E_API_PORT / E2E_DOCS_PORT isolate concurrent runs from different checkouts. The
// servers start separately and are each health-checked, so a port that is already taken fails
// the run up front instead of silently testing another checkout's server. The docs port defaults
// to the web port + 2000, so setting E2E_WEB_PORT alone keeps a run isolated.
const port = (value: string | undefined, fallback: number) => Number(value || fallback);
const webPort = port(process.env.E2E_WEB_PORT, 5173);
const apiPort = port(process.env.E2E_API_PORT, 3001);
const docsPort = port(process.env.E2E_DOCS_PORT, webPort + 2000);
const baseURL = `http://localhost:${webPort}`;
const docsURL = `http://127.0.0.1:${docsPort}`;

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    // The browser's language picks the app's starting language (apps/web/src/i18n): the suites that read Italian copy
    // run with an Italian browser; i18n.spec.ts sets its own languages.
    { name: 'chromium', testIgnore: /docs\.spec\.ts$/, use: { ...devices['Desktop Chrome'], locale: 'it-IT' } },
    // The docs site under its own CSP, served as CloudFront serves /docs/* (scripts/docs-serve.ts).
    { name: 'docs', testMatch: /docs\.spec\.ts$/, use: { ...devices['Desktop Chrome'], baseURL: docsURL } },
  ],
  webServer: [
    {
      command: 'npm run start -w @openfatture/api',
      url: `http://127.0.0.1:${apiPort}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { API_PORT: String(apiPort), AUTH_MODE: 'demo', NODE_ENV: 'development', MULTI_TENANT: 'true', DATA_FILE: `/tmp/openfatture-e2e-${process.pid}.json` },
    },
    {
      command: 'npm run dev -w @openfatture/web',
      url: baseURL,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { WEB_PORT: String(webPort), API_PORT: String(apiPort), DOCS_PORT: String(docsPort) },
    },
    {
      // Serves apps/docs/dist (building it first if there is none) with the generated DocsHeaders CSP.
      command: `npx tsx scripts/docs-serve.ts --port ${docsPort}`,
      url: `${docsURL}/docs/it/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
