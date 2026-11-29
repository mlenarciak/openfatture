import { defineConfig, devices } from '@playwright/test';

// E2E_WEB_PORT / E2E_API_PORT isolate concurrent runs from different checkouts.
const webPort = Number(process.env.E2E_WEB_PORT ?? 5173);
const apiPort = Number(process.env.E2E_API_PORT ?? 3001);
const baseURL = `http://localhost:${webPort}`;

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { WEB_PORT: String(webPort), API_PORT: String(apiPort), PORT: String(apiPort), AUTH_MODE: 'demo', NODE_ENV: 'development', MULTI_TENANT: 'true', DATA_FILE: `/tmp/openfatture-e2e-${process.pid}.json` },
  },
});
