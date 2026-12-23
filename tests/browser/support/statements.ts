import type { Locator, Page } from '@playwright/test';

export const statementFile = 'reference;date;direction;amount;currency\r\nPrivateA;2026-12-01;credit;54,00;EUR\r\n' +
  'PrivateB;2026-12-02;debit;40,50;EUR\r\n';
export const grants = ['statements:write', 'collections:read', 'received_invoices:read', 'invoices:read'];
export async function bank(page: Page, live = false) {
  await page.setViewportSize({ width: 360, height: 850 });
  await page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/scadenziario"]').click();
  const panel = page.locator('.statement-panel');
  await panel.locator(':scope > summary').click();
  return panel;
}
export async function file(panel: Locator, text = statementFile) {
  await panel.locator('input[name=account]').fill('main');
  await panel.locator('input[name=statement]').setInputFiles({
    name: 'sensitive-name.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
}
