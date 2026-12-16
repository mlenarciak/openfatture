import { defineConfig, devices } from '@playwright/test';

// E2E_WEB_PORT / E2E_API_PORT / E2E_DOCS_PORT / E2E_COGNITO_PORT isolate concurrent runs from different
// checkouts. The servers start separately and are each health-checked, so a port that is already taken
// fails the run up front instead of silently testing another checkout's server. The docs port defaults
// to the web port + 2000 and the Cognito mock's to the API port + 5, so setting the web and API ports
// keeps a run isolated.
const port = (value: string | undefined, fallback: number) => Number(value || fallback);
const webPort = port(process.env.E2E_WEB_PORT, 5173);
const apiPort = port(process.env.E2E_API_PORT, 3001);
const docsPort = port(process.env.E2E_DOCS_PORT, webPort + 2000);
const cognitoPort = port(process.env.E2E_COGNITO_PORT, apiPort + 5);
const pilotPort = port(process.env.E2E_PILOT_PORT, webPort + 1);
const pilotApi = port(process.env.E2E_PILOT_API_PORT, apiPort + 1);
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
    // The app starts in Italian whatever the browser's language (apps/web/src/i18n/locales.ts); i18n.spec.ts chooses
    // English the way a visitor does, and checks every screen in both languages.
    { name: 'chromium', testIgnore: /docs\.spec\.ts$/, use: { ...devices['Desktop Chrome'] } },
    // The docs site under its own CSP, served as CloudFront serves /docs/* (scripts/docs-serve.ts).
    { name: 'docs', testMatch: /docs\.spec\.ts$/, use: { ...devices['Desktop Chrome'], baseURL: docsURL } },
  ],
  webServer: [
    // A separate in-memory /v1 store for the downloadable localhost example and the unauthenticated pilot.
    {
      command: 'npm run start -w @openfatture/api -- --pilot',
      url: `http://127.0.0.1:${pilotApi}/health`,
      reuseExistingServer: false, timeout: 30_000, env: { API_PORT: String(pilotApi) },
    },
    {
      command: 'npm run dev:pilot -w @openfatture/web',
      url: `http://localhost:${pilotPort}`,
      reuseExistingServer: false, timeout: 30_000,
      env: { WEB_PORT: String(pilotPort), API_PORT: String(pilotApi), DOCS_PORT: String(docsPort) },
    },
    {
      command: 'npm run start -w @openfatture/api',
      url: `http://127.0.0.1:${apiPort}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        API_PORT: String(apiPort), AUTH_MODE: 'demo', NODE_ENV: 'development', MULTI_TENANT: 'true', DATA_FILE: `/tmp/openfatture-e2e-${process.pid}.json`,
        // The session token handler against the Cognito mock below; the page reaches it through the Vite proxy, so the
        // __Host- cookie is a real one in the browser's jar. The key is a fixed test value, local only.
        COGNITO_OAUTH_DOMAIN: `http://127.0.0.1:${cognitoPort}`, COGNITO_OAUTH_CLIENT_ID: 'e2e-web-client',
        SESSION_ORIGIN: baseURL, SESSION_REDIRECT_URI: `${baseURL}/auth/callback`, SESSION_COOKIE_KEY: 'e2e-only-session-cookie-secret-never-used-elsewhere',
      },
    },
    {
      // UsersV2's managed-login domain, mocked (tests/browser/support/cognito-mock.ts).
      command: `npx tsx tests/browser/support/cognito-mock.ts --port ${cognitoPort}`,
      url: `http://127.0.0.1:${cognitoPort}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      // The test server proxies the shared demo identity. Keep both Vite instances on loopback.
      command: 'npm exec --workspace=@openfatture/web --no -- vite --host localhost',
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
