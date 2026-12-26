import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { expect, test as base, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { chooseLanguage, type Locale } from './language';
import { consentStatus } from './session';

export const origin = 'http://localhost:' + (process.env.E2E_PILOT_PORT || Number(process.env.E2E_WEB_PORT || 5173) + 1);
const user = (subject: string) => 'Bearer user:' + subject;
const mailbox = (subject: string) => subject + '@example.invalid';

function fixture(request: APIRequestContext, api: string, company: string) {
  async function post(subject: string, path: string, data?: unknown, tenant?: string) {
    const response = await request.post(api + '/v1' + path, { data, headers: {
      authorization: user(subject),
      ...(tenant ? { 'openfatture-company': tenant, 'openfatture-mode': 'test' } : {}),
    } });
    expect(response.ok(), path + ' → ' + response.status()).toBe(true);
    return response.status() === 204 ? undefined : response.json();
  }
  async function sandbox(subject: string, name: string) {
    const result = await post(subject, '/companies', { display_name: name, sandbox_only: true, preset: 'forfettario_professional' });
    return result.id as string;
  }
  async function join(subject: string, role: string, scopes?: string[], tenant = company, owner = 'anna') {
    const { invitation } = await post(owner, '/companies/' + tenant + '/invitations', { email: mailbox(subject), role, scopes });
    await post(subject, '/me/invitations/' + invitation.id + '/accept');
  }
  async function browser(page: Page, subject: string, locale: Locale = 'it') {
    await chooseLanguage(page, locale);
    const log: { method: string; path: string; company?: string; mode?: string; status: number }[] = [];
    await page.route(origin + '/v1/**', async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents') return route.fulfill({ json: consentStatus(true) });
      const headers = current.headers();
      const response = await route.fetch({ url: api + pathname + search, headers: { ...headers, authorization: user(subject) }, maxRedirects: 0 });
      log.push({ method: current.method(), path: pathname, company: headers['openfatture-company'], mode: headers['openfatture-mode'], status: response.status() });
      await route.fulfill({ response });
    });
    await page.goto(origin);
    // A cold Vite graph, session and consent reads can outlast the interaction timeout under concurrent builds.
    await expect(page.locator('.company-heading, .onboarding')).toBeVisible({ timeout: 15_000 });
    return log;
  }
  return { post, sandbox, join, browser, api, company };
}

export async function withLocalApi(name: 'teams' | 'personal' | 'activity', context: BrowserContext, use: (api: string, company: string) => Promise<void>, ...args: string[]) {
  const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser/support/' + name + '-api.ts', ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: server.stdout });
  try {
    const [line] = await once(output, 'line') as [string];
    const { api, company } = JSON.parse(line) as { api: string; company: string };
    expect(api).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await use(api, company);
    // A passing assertion can leave a detail panel loading. Finish each active route.fetch while
    // Fastify is still reachable, including routes in additional tabs opened by this test.
    await Promise.all(context.pages().map(page => page.unrouteAll({ behavior: 'wait' })));
    await context.unrouteAll({ behavior: 'wait' });
  } finally {
    output.close();
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill('SIGTERM');
      await stopped;
    }
  }
}

export type Team = ReturnType<typeof fixture>;
export const test = base.extend<{ team: Team }>({
  team: async ({ request, context }, use) => {
    await withLocalApi('teams', context, (api, company) => use(fixture(request, api, company)));
  },
});

export async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const modal of await page.getByRole('dialog').all()) {
    expect(await modal.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
}
