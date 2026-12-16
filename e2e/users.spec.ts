import { ADMIN, expect, fastSetup, test } from './fixtures.js';

test('users: owner invites, the admin accepts in a new browser and sees no owner-only buttons', async ({ app, browser }) => {
  const seeded = await fastSetup(app);
  const ownerCtx = await browser.newContext({ baseURL: app.url, storageState: seeded.storageState });
  const owner = await ownerCtx.newPage();

  await owner.goto('/settings?tab=people');
  await owner.getByRole('button', { name: 'Create invite link' }).click();
  const link = await owner.locator('.reveal code').innerText();
  const invitePath = new URL(link).pathname;
  expect(invitePath).toMatch(/^\/invite\/.+/);

  // A separate browser context: no shared cookies with the owner.
  const adminCtx = await browser.newContext({ baseURL: app.url });
  const admin = await adminCtx.newPage();
  await admin.goto(invitePath);
  await admin.getByLabel('Email').fill(ADMIN.email);
  await admin.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await admin.getByLabel('Confirm password').fill(ADMIN.password);
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Playlists' })).toBeVisible();

  await admin.goto('/settings?tab=people');
  await expect(admin.getByRole('cell', { name: `${ADMIN.email} (you)` })).toBeVisible();
  // Admins can invite, but cannot remove, reset or hand over ownership.
  await expect(admin.getByRole('button', { name: 'Create invite link' })).toBeVisible();
  await expect(admin.getByRole('button', { name: /^(Remove|Reset password|Make owner)/ })).toHaveCount(0);

  // The owner, by contrast, sees them for the new admin.
  await owner.reload();
  await expect(owner.getByRole('cell', { name: ADMIN.email, exact: true })).toBeVisible();
  await expect(owner.getByRole('button', { name: `Remove ${ADMIN.email}` })).toBeVisible();
  await expect(owner.getByRole('button', { name: `Make owner: ${ADMIN.email}` })).toBeVisible();

  // The invite works once.
  const again = await browser.newContext({ baseURL: app.url });
  const page = await again.newPage();
  await page.goto(invitePath);
  await expect(page.getByText('expired or was already used')).toBeVisible();

  await Promise.all([ownerCtx.close(), adminCtx.close(), again.close()]);
});
