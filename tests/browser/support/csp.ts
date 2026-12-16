import type { Page } from '@playwright/test';

export async function watchCsp(page: Page) {
  const violations: string[] = [];
  // A binding and an init script survive navigations and run before any page script, outside the page's CSP.
  await page.exposeBinding('reportCspViolation', (_source, violation: string) => { violations.push(violation); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      (window as unknown as { reportCspViolation(violation: string): void }).reportCspViolation(`${event.violatedDirective} blocked ${event.blockedURI || 'inline'} at ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  page.on('console', message => { if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text()); });
  return violations;
}
