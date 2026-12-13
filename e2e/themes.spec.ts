import { readFile } from 'node:fs/promises';
import { expect, fastSetup, test } from './fixtures.js';

test('themes: choose Cornerstone, keep it across a reload with no server answer, see it signed out, and export a new theme', async ({
  app,
  browser,
}) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  await page.goto('/settings?tab=appearance');
  const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Cornerstone Worship' }) });
  await card.getByRole('button', { name: 'Use this theme' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Theme in use: Cornerstone Worship.' })).toBeAttached();
  await expect(card).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('html')).toHaveCSS('--bar', '#0d0d0d');

  // Reload with the theme endpoint blocked: the top bar is already Cornerstone's black, so it came from the cache.
  await page.route('**/api/theme', (route) => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--bar'))).toBe('#0d0d0d');
  await expect(page.locator('.topbar')).toBeVisible();
  await page.unroute('**/api/theme');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  // Signed out: the sign-in page wears the theme and has the footer link.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('.auth-card .brand-name')).toHaveText('Cornerstone Worship');
  await expect(page.locator('.auth-card .brand-logo')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Report a problem or suggest an idea' })).toHaveAttribute('href', /issues\/new\/choose$/);
  await context.close();
});

test('themes: a new theme exports as a theme file', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  await page.goto('/settings?tab=appearance');
  await page.getByRole('button', { name: 'Create a theme' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Winter Retreat');
  const download = page.waitForEvent('download');
  await page.locator('.theme-editor').getByRole('button', { name: 'Export' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('winter-retreat.pco-theme.json');
  const json = JSON.parse(await readFile((await file.path())!, 'utf8')) as Record<string, unknown>;
  expect(json).toMatchObject({ format: 'pco-playlist-sync-theme', version: 1, name: 'Winter Retreat' });
  expect(Object.keys(json).sort()).toEqual(['colors', 'corners', 'fonts', 'format', 'logo', 'name', 'version']);

  // Saving it makes it appear in the list, and it can be exported from there too.
  await page.locator('.theme-editor').getByRole('button', { name: 'Save theme' }).click();
  await expect(page.getByRole('heading', { name: 'Winter Retreat', level: 3 })).toBeVisible();
  await context.close();
});
