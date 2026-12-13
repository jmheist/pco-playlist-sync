import { fileURLToPath } from 'node:url';
import { E2E, expect, OWNER, signInOnSpotify, test } from '../../e2e/fixtures.js';

const OUT = fileURLToPath(new URL('../../docs/images/', import.meta.url));

/** Walks the setup wizard against the mocks and saves the screenshots the docs use. Not part of `npm run e2e`. */
test('capture documentation screenshots', async ({ page }) => {
  const shot = (name: string, fullPage = false) => page.screenshot({ path: `${OUT}${name}.png`, fullPage });

  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password', { exact: true }).fill(OWNER.password);
  await page.getByLabel('Confirm password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Create owner account' }).click();

  await expect(page.getByRole('heading', { name: 'Planning Center' })).toBeVisible();
  await page.getByLabel('Client ID').fill('example-client-id-pco');
  await page.getByLabel('Secret').fill('example-secret');
  await shot('setup-pco');
  await page.getByRole('button', { name: 'Test and save' }).click();

  await expect(page.getByRole('heading', { name: 'Spotify app' })).toBeVisible();
  await page.getByLabel('Client ID').fill('example-client-id');
  await page.getByLabel('Client secret').fill('example-client-secret');
  await shot('setup-spotify-app');
  await page.getByRole('button', { name: 'Save app details' }).click();

  await expect(page.getByRole('heading', { name: 'Spotify sign-in' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in to Spotify' }).click();
  const landed = await signInOnSpotify(page);
  await page.getByLabel('Paste the address you landed on').fill(landed);
  await shot('setup-spotify-paste-back');
  await page.getByRole('button', { name: 'Finish sign-in' }).click();

  await expect(page.getByRole('heading', { name: 'Playlists', level: 2 })).toBeVisible();
  await page.getByLabel('Service type in Planning Center').selectOption({ label: E2E.serviceTypeName });
  await page.getByText('Create a new playlist').click();
  await expect(page.getByLabel('Playlist name')).toHaveValue(E2E.setlistName);
  await page.getByRole('button', { name: 'Save playlist' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Saved “${E2E.setlistName}”` })).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await page.getByRole('link', { name: 'Go to the dashboard' }).click();

  await expect(page.getByRole('article', { name: E2E.setlistName }).getByText('Up to date')).toBeVisible();
  await shot('dashboard');

  await page.goto('/playlists');
  await expect(page.getByRole('heading', { name: 'Playlists' }).first()).toBeVisible();
  await shot('playlists', true);

  await page.goto('/review');
  await expect(page.getByRole('article').filter({ hasText: E2E.songs.ambiguous })).toBeVisible();
  await shot('review', true);

  await page.goto('/settings?tab=appearance');
  await expect(page.getByRole('heading', { name: 'Theme', level: 2 })).toBeVisible();
  await shot('appearance', true);
});
