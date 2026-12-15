import { expect, fastSetup, test } from './fixtures.js';

test('logs: a tab of Settings with Sync runs and Audit log, and the address remembers both', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  // The old address still works.
  await page.goto('/logs');
  await expect(page).toHaveURL(/\/settings\?tab=logs$/);
  await expect(page.getByRole('tab', { name: 'Logs', selected: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Sync runs', selected: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Sync runs' })).toBeVisible();

  await page.getByRole('tab', { name: 'Audit log' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=logs&log=audit$/);
  await expect(page.getByRole('tab', { name: 'Audit log', selected: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Audit log' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Audit log', selected: true })).toBeVisible();
  await context.close();
});
