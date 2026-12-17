import { test as base, expect, request, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E, MOCK_PORTS } from '../test/mocks/e2e-constants.js';

export { E2E, expect };

const MOCK = `http://127.0.0.1:${MOCK_PORTS.pco}`;
const SERVER_ENTRY = fileURLToPath(new URL('../dist/server/index.js', import.meta.url));

/** Where Spotify sends the browser (paste-back flow); nothing listens there, the tests stub it. */
export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:8888/callback';

export const OWNER = { email: 'owner@example.test', password: 'correct horse battery staple 1' };
export const ADMIN = { email: 'admin@example.test', password: 'another long passphrase 2' };

export interface MockTrack {
  id: string;
  name: string;
  explicit: boolean;
}
export interface MockState {
  violations: string[];
  pcoRequests: number;
  authorizeRequests: string[];
  playlists: { id: string; name: string; public: boolean; trackUris: string[]; tracks: (MockTrack | null)[] }[];
  spotifyWrites: string[];
  tokenRequests: number;
}

export const mockState = async (): Promise<MockState> => (await fetch(`${MOCK}/__control/state`)).json() as Promise<MockState>;

/** Polls the mock until the named playlist's track names equal `names` (no sleeps). */
export async function expectPlaylistTracks(name: string, names: string[]): Promise<void> {
  await expect
    .poll(async () => (await mockState()).playlists.find((p) => p.name === name)?.tracks.map((t) => t?.name ?? null) ?? null, {
      message: `tracks of playlist "${name}"`,
    })
    .toEqual(names);
}

/** Every track on every mock playlist is clean, and nothing unsafe was called. */
export async function expectNothingUnsafe(): Promise<void> {
  const s = await mockState();
  expect(s.violations, 'mock safety violations (PCO writes, removed endpoints, explicit tracks)').toEqual([]);
  for (const p of s.playlists) for (const t of p.tracks) expect(t, `unknown track on ${p.name}`).not.toBeNull();
  const explicit = s.playlists.flatMap((p) => p.tracks.filter((t) => t?.explicit).map((t) => t!.name));
  expect(explicit, 'explicit tracks on a mock playlist').toEqual([]);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

export interface RunningApp {
  url: string;
  dataDir: string;
}

async function startApp(): Promise<{ app: RunningApp; stop: () => Promise<void> }> {
  const dataDir = await mkdtemp(join(tmpdir(), 'pco-e2e-'));
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      LOG_LEVEL: 'warn',
      PCO_BASE_URL: MOCK,
      SPOTIFY_API_BASE_URL: `http://127.0.0.1:${MOCK_PORTS.spotifyApi}`,
      SPOTIFY_ACCOUNTS_BASE_URL: `http://127.0.0.1:${MOCK_PORTS.spotifyAccounts}`,
      // Test runs never report to the real Worker; the mock server just answers 404.
      REPORTING_URL: MOCK,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exited = new Promise<never>((_, reject) => child.once('exit', (code) => reject(new Error(`App exited early (code ${code})`))));
  exited.catch(() => undefined);
  const url = `http://127.0.0.1:${port}`;
  const ready = (async () => {
    // Bounded wait on the health endpoint (the app is a separate process; there is no event to await).
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; ) {
      try {
        if ((await fetch(`${url}/api/health`)).ok) return;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('App did not become healthy in 20 s');
  })();
  try {
    await Promise.race([ready, exited]);
  } catch (e) {
    child.kill('SIGKILL');
    await rm(dataDir, { recursive: true, force: true });
    throw e;
  }
  const stop = async () => {
    const done = new Promise<void>((r) => child.once('exit', () => r()));
    child.kill('SIGTERM');
    await Promise.race([done, new Promise<void>((r) => setTimeout(r, 5_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await rm(dataDir, { recursive: true, force: true });
  };
  return { app: { url, dataDir }, stop };
}

/**
 * Opens the Spotify sign-in the app offers in a new tab, lets the mock redirect it back, and returns the address
 * the tab was sent to (what a person would copy from the address bar). Nothing listens on that address, so the
 * tab ends on an error page; the redirect request itself is what we read.
 */
export async function signInOnSpotify(page: Page): Promise<string> {
  const landing = page.context().waitForEvent('request', (r) => r.url().startsWith(`${SPOTIFY_REDIRECT_URI}?`));
  const popup = page.context().waitForEvent('page');
  await page.getByRole('button', { name: 'Open Spotify sign-in' }).click();
  const tab = await popup;
  const landed = (await landing).url();
  await tab.close();
  return landed;
}

export interface Seeded {
  api: APIRequestContext;
  /** Session cookie of the signed-in owner, for new browser contexts. */
  storageState: Awaited<ReturnType<APIRequestContext['storageState']>>;
  mapping: { id: string; name: string };
}

/** Fast path for specs that are not about setup: the whole wizard through the API, ending with one Setlist playlist. */
export async function fastSetup(app: RunningApp): Promise<Seeded> {
  const api = await request.newContext({ baseURL: app.url });
  const ok = async (res: Promise<APIResponse>, what: string): Promise<APIResponse> => {
    const r = await res;
    expect(r.ok(), `${what}: ${r.status()} ${await r.text()}`).toBe(true);
    return r;
  };
  await ok(api.post('/api/setup/owner', { data: OWNER }), 'create owner');
  await ok(api.put('/api/connections/pco', { data: { appId: 'e2e-app', secret: 'e2e-secret' } }), 'connect PCO');
  await ok(api.put('/api/connections/spotify/app', { data: { clientId: 'e2e-client', clientSecret: 'e2e-client-secret' } }), 'Spotify app');
  const start = (await (await ok(api.post('/api/connections/spotify/start'), 'start Spotify')).json()) as { authorizeUrl: string };
  // The mock authorize endpoint answers with a redirect to the redirect URI; its Location is the pasted address.
  const authorize = await fetch(start.authorizeUrl, { redirect: 'manual' });
  const landed = authorize.headers.get('location');
  expect(landed, 'mock authorize redirect').toContain(SPOTIFY_REDIRECT_URI);
  await ok(api.post('/api/connections/spotify/complete', { data: { callbackUrl: landed } }), 'finish Spotify sign-in');
  const created = (await (
    await ok(
      api.post('/api/mappings', {
        data: { type: 'setlist', serviceTypeId: E2E.serviceTypeId, playlist: { create: { name: E2E.setlistName, public: false } }, confirmReplace: false },
      }),
      'create setlist mapping',
    )
  ).json()) as { mapping: { id: string; name: string } };
  await ok(api.post('/api/setup/complete', { data: { reportingEnabled: true } }), 'complete setup');
  return { api, storageState: await api.storageState(), mapping: created.mapping };
}

export async function setMockPlaylistTracks(id: string, trackUris: string[]): Promise<void> {
  const res = await fetch(`${MOCK}/__control/playlist-tracks`, { method: 'POST', body: JSON.stringify({ id, trackUris }) });
  expect(res.ok).toBe(true);
}

interface Fixtures {
  app: RunningApp;
  /** Resets the mock servers before the test and fails it afterwards if anything unsafe happened. */
  mock: void;
}

export const test = base.extend<Fixtures>({
  mock: [
    // Playwright requires the destructuring pattern here.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await fetch(`${MOCK}/__control/reset`, { method: 'POST' });
      await use();
      const after = await mockState();
      expect(after.violations, 'mock safety violations').toEqual([]);
      // Every spec syncs, so the app must have reached the PCO mock (a hard-coded real host would bypass the write check).
      expect(after.pcoRequests, 'app requests that reached the PCO mock').toBeGreaterThan(0);
    },
    { auto: true },
  ],
  app: async ({ mock: _mock }, use) => {
    const { app, stop } = await startApp();
    try {
      await use(app);
    } finally {
      await stop();
    }
  },
  baseURL: async ({ app }, use) => use(app.url),
});
