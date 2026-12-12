import { expect, fastSetup, test } from './fixtures.js';

test('logs: Sync runs and Audit log are tabs, and the address remembers the tab', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  await page.goto('/logs');
  await expect(page.getByRole('tab', { name: 'Sync runs', selected: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Sync runs' })).toBeVisible();

  await page.getByRole('tab', { name: 'Audit log' }).click();
  await expect(page).toHaveURL(/\/logs\?tab=audit$/);
  await expect(page.getByRole('tab', { name: 'Audit log', selected: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Audit log' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Audit log', selected: true })).toBeVisible();
  await context.close();
});
