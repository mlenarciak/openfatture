import { expect, test, type Page, type Route } from '@playwright/test';
import { withLocalApi } from './support/teams';

test('local API closes after in-flight handlers on every page and the browser context', async ({ context, page }) => {
  const tabs = [page, await context.newPage(), await context.newPage()];
  const started = tabs.map(() => Promise.withResolvers<void>());
  const finished: string[] = [];
  let loads: ReturnType<Page['goto']>[] = [];
  await withLocalApi('teams', context, async api => {
    const handler = (index: number) => async (route: Route) => {
      started[index]!.resolve();
      // Start the backend work only when all three requests have reached their handlers.
      await Promise.all(started.map(s => s.promise));
      const response = await route.fetch({ headers: { authorization: 'Bearer user:anna' } });
      expect(response.status()).toBe(200);
      expect((await response.json()).user.subject).toBe('anna');
      await route.fulfill({ response });
      finished.push('read-' + index);
    };
    const target = api + '/v1/me';
    await context.route(target, handler(2));
    await tabs[0]!.route(target, handler(0));
    await tabs[1]!.route(target, handler(1));
    loads = tabs.map(tab => tab.goto(target));
    await Promise.all(started.map(s => s.promise));
    expect(finished).toEqual([]);
  });
  expect(finished.sort()).toEqual(['read-0', 'read-1', 'read-2']);
  for (const response of await Promise.all(loads)) expect(response?.status()).toBe(200);
});
