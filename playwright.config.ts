import { defineConfig, devices } from '@playwright/test';

// E2E_WEB_PORT / E2E_API_PORT isolate concurrent runs from different checkouts. The API and web
// servers start separately and are each health-checked, so a port that is already taken fails
// the run up front instead of silently testing another checkout's server.
const port = (value: string | undefined, fallback: number) => Number(value || fallback);
const webPort = port(process.env.E2E_WEB_PORT, 5173);
const apiPort = port(process.env.E2E_API_PORT, 3001);
const baseURL = `http://localhost:${webPort}`;

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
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
      env: { WEB_PORT: String(webPort), API_PORT: String(apiPort) },
    },
  ],
});
