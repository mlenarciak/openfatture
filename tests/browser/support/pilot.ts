import { test as base } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

export const origin = 'http://localhost:' + (process.env.E2E_PILOT_PORT || Number(process.env.E2E_WEB_PORT || 5173) + 1);
// Bulk pagination fixtures plus the other journeys would share one 120 requests/minute local limit.
// Give each test an isolated loopback API with the real storage, rate limiter, validator and provider worker.
export const pilot = base.extend<{ api: string }>({
  api: async ({ page }, use) => {
    // Use the same Node loader and entry as dev:pilot. Port 0 lets the kernel allocate a free loopback port.
    const app = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/server.ts', '--pilot'], {
      env: { ...process.env, API_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const output = createInterface({ input: app.stdout });
    const address = async () => {
      for await (const line of output) {
        const match = /http:\/\/127\.0\.0\.1:\d+$/.exec(line);
        if (match) return match[0];
      }
      throw new Error('Pilot failed before listening');
    };
    const endpoints = origin + '/v1/**';
    try {
      const api = await address();
      await page.route(endpoints, async route => {
        const { pathname, search } = new URL(route.request().url());
        const response = await route.fetch({ url: api + pathname + search, maxRedirects: 0 });
        await route.fulfill({ response });
      });
      await use(api);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      output.close();
      if (app.exitCode === null && app.signalCode === null) {
        const stopped = once(app, 'exit');
        app.kill('SIGTERM');
        await stopped;
      }
    }
  },
});
