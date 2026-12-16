import { E2E, expect, expectNothingUnsafe, fastSetup, mockState, setMockPlaylistTracks, test } from './fixtures.js';

test('playlists page: Refresh all syncs and the mock records the playlist write', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  const before = await mockState();
  const playlist = before.playlists.find((p) => p.name === E2E.setlistName)!;
  const good = [...playlist.trackUris];
  expect(good.length).toBeGreaterThan(0);

  // Someone empties the playlist on Spotify; Refresh all must put the songs back.
  await setMockPlaylistTracks(playlist.id, []);
  await page.goto('/');
  await expect(page.getByRole('article', { name: E2E.setlistName })).toBeVisible();
  const writesBefore = (await mockState()).spotifyWrites.length;
  await page.getByRole('button', { name: 'Refresh all' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Synced 1 playlist/ })).toBeVisible();

  await expect
    .poll(async () => (await mockState()).playlists.find((p) => p.id === playlist.id)?.trackUris)
    .toEqual(good);
  // Refresh all itself wrote to the playlist (the setup writes are already counted in writesBefore).
  const after = await mockState();
  expect(after.spotifyWrites.length).toBeGreaterThan(writesBefore);
  expect(after.spotifyWrites.slice(writesBefore).some((w) => w.includes(`/v1/playlists/${playlist.id}/items`))).toBe(true);
  await expectNothingUnsafe();
  await context.close();
});
