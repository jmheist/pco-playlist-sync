import { E2E, expect, expectNothingUnsafe, fastSetup, mockState, test } from './fixtures.js';

test('review: choosing a candidate updates the Spotify playlist', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const context = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const page = await context.newPage();

  await page.goto('/review');
  // Two songs need a person: the ambiguous one (two clean versions) and the one with only an explicit version.
  const ambiguous = page.getByRole('article').filter({ hasText: E2E.songs.ambiguous });
  const explicitOnly = page.getByRole('article').filter({ hasText: E2E.songs.explicitOnly });
  await expect(ambiguous).toBeVisible();
  await expect(explicitOnly).toBeVisible();
  await expect(explicitOnly.getByText(/no match|explicit/i).first()).toBeVisible();
  // The explicit track is never offered as a candidate.
  await expect(page.locator('.candidate').filter({ hasText: 'Explicit Band' })).toHaveCount(0);

  // Pick the second version (Choir Beta).
  const beta = ambiguous.locator('.candidate').filter({ hasText: 'Choir Beta' });
  await beta.getByRole('button', { name: 'Use this' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Match saved.' })).toBeVisible();
  await expect(ambiguous.getByText(/^Matched to/)).toBeVisible();
  await expect(ambiguous.locator('.candidate')).toHaveCount(0);

  // The chosen song folds down to one line; Change brings the choices back and Cancel folds it again.
  await ambiguous.getByRole('button', { name: 'Change' }).click();
  await expect(ambiguous.locator('.candidate').first()).toBeVisible();
  await ambiguous.getByRole('button', { name: 'Cancel' }).click();
  await expect(ambiguous.getByText(/^Matched to/)).toBeVisible();
  await expect(ambiguous.locator('.candidate')).toHaveCount(0);

  // The mock playlist now has Choir Beta's version, not Choir Alpha's, and nothing explicit.
  await expect
    .poll(async () => {
      const p = (await mockState()).playlists.find((x) => x.name === E2E.setlistName);
      return p?.tracks.filter((t) => t?.name === E2E.songs.ambiguous).map((t) => t?.id);
    })
    .toEqual(['HolyBeta00001']);
  const tracks = (await mockState()).playlists[0]!.tracks.map((t) => t?.name);
  expect(tracks).not.toContain(E2E.songs.explicitOnly);
  await expectNothingUnsafe();
  await context.close();
});
