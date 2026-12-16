import { expect, fastSetup, test } from './fixtures.js';

test('settings: one section at a time, and the address remembers the tab', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  await page.goto('/settings');
  await expect(page.getByRole('tab', { name: 'Sync', selected: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sync and matching' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'API keys' })).toHaveCount(0);

  await page.getByRole('tab', { name: 'Connections' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=connections$/);
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sync and matching' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Connections', selected: true })).toBeVisible();

  // The old address of the API keys tab opens Connections, where they are now.
  await page.goto('/settings?tab=keys');
  await expect(page).toHaveURL(/\/settings\?tab=connections$/);

  await page.goto('/settings?tab=connections');
  await expect(page.getByRole('tab', { name: 'Connections', selected: true })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Planning Center' })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Spotify' })).toBeVisible();

  await page.getByRole('tab', { name: 'Appearance' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=appearance$/);
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Cornerstone Worship' })).toBeVisible();

  // The old Appearance address still works: it opens this tab.
  await page.goto('/settings/appearance');
  await expect(page).toHaveURL(/\/settings\?tab=appearance$/);
  await expect(page.getByRole('tab', { name: 'Appearance', selected: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Backups and version' }).click();
  await expect(page.getByRole('heading', { name: 'Backups' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Version and updates' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download backup' })).toHaveAttribute('href', '/api/backups/download');
  await expect(page.getByRole('button', { name: 'Restore from a file…' })).toBeVisible();
  await context.close();
});
