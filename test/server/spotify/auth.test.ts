import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { setupServer } from 'msw/node';
import { createHash, randomBytes } from 'node:crypto';
import { makeTestDb } from '../../helpers/db.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { mappings } from '../../../src/server/db/schema.js';
import { createSecretStore, type SecretStore } from '../../../src/server/secrets/crypto.js';
import { queryAudit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { loadConfig, type Config } from '../../../src/server/config.js';
import {
  createSpotifyAuth,
  redirectUriFor,
  SpotifyAccountMismatchError,
  SpotifyAuthBrokenError,
  SpotifyUnavailableError,
  SPOTIFY_SCOPES,
} from '../../../src/server/spotify/auth.js';
import { createSpotifyMock } from '../../mocks/spotify.js';

const mock = createSpotifyMock();
const server = setupServer(...mock.handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mock.reset());
afterAll(() => server.close());

const REDIRECT = 'http://127.0.0.1:8888/callback';
let db: Db;
let secrets: SecretStore;
let clock: Date;

function setup() {
  return createSpotifyAuth({ db, secrets, now: () => clock });
}

beforeEach(() => {
  db = makeTestDb().db;
  secrets = createSecretStore(db, randomBytes(32));
  secrets.set('spotify.clientId', 'client-abc');
  secrets.set('spotify.clientSecret', 'shh');
  clock = new Date('2026-01-01T00:00:00Z');
});

const auditActions = () => queryAudit(db, { limit: 50 }).items.map((i) => i.action);

async function connect(auth = setup()) {
  const { authorizeUrl, state } = auth.startAuth(REDIRECT);
  const result = await auth.completeAuth({ callbackUrl: `${REDIRECT}?code=abc&state=${state}` }, { kind: 'system' });
  return { auth, authorizeUrl, state, result };
}

describe('redirectUriFor', () => {
  const cfg = (publicUrl: string | null): Config => ({ ...loadConfig({}), publicUrl });
  it('uses the loopback http URI for plain HTTP LAN requests', () => {
    expect(redirectUriFor(cfg(null), false, '192.168.1.5:8888')).toBe('http://127.0.0.1:8888/callback');
    expect(redirectUriFor(cfg('http://192.168.1.5:8888'), false, '192.168.1.5:8888')).toBe('http://127.0.0.1:8888/callback');
  });
  it('uses https with the request host for HTTPS requests', () => {
    expect(redirectUriFor(cfg(null), true, 'sync.example.org')).toBe('https://sync.example.org/callback');
  });
  it('uses the https publicUrl host when configured', () => {
    expect(redirectUriFor(cfg('https://sync.example.org:8443'), false, '10.0.0.2:8888')).toBe('https://sync.example.org:8443/callback');
  });
});

describe('startAuth', () => {
  it('builds an S256 PKCE authorize URL with scopes, redirect and state', () => {
    const { authorizeUrl, state } = setup().startAuth(REDIRECT);
    const u = new URL(authorizeUrl);
    expect(u.origin + u.pathname).toBe('https://accounts.spotify.com/authorize');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('scope')).toBe(SPOTIFY_SCOPES);
    expect(u.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(u.searchParams.get('client_id')).toBe('client-abc');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('state')).toBe(state);
    expect(Buffer.from(state, 'base64url')).toHaveLength(32);
  });
});

describe('completeAuth', () => {
  it('completes from a pasted full callback URL, stores tokens, audits without secrets', async () => {
    const { authorizeUrl, result } = await connect();
    expect(result).toEqual({ userId: 'spotify_user_1', displayName: 'Example Worship', returnTo: 'setup' });
    expect(secrets.get('spotify.refreshToken')).toBe('refresh-1');
    expect(secrets.get('spotify.accessToken')).toBe('access-1');
    expect(secrets.get('spotify.accessTokenExpiresAt')).toBe(String(clock.getTime() + 3600_000));

    const tok = mock.state.tokenRequests[0]!;
    expect(tok.grant_type).toBe('authorization_code');
    expect(tok.redirect_uri).toBe(REDIRECT);
    expect(tok.client_id).toBe('client-abc');
    const challenge = new URL(authorizeUrl).searchParams.get('code_challenge');
    expect(createHash('sha256').update(tok.code_verifier!).digest('base64url')).toBe(challenge);

    const entry = queryAudit(db, { limit: 5, action: 'connection.spotify_connected' }).items[0]!;
    expect(entry.after).toEqual({ userId: 'spotify_user_1', displayName: 'Example Worship' });
    expect(JSON.stringify(entry)).not.toMatch(/access-1|refresh-1|shh/);
  });

  it('accepts code + state params', async () => {
    const auth = setup();
    const { state } = auth.startAuth(REDIRECT);
    await expect(auth.completeAuth({ code: 'abc', state }, { kind: 'system' })).resolves.toMatchObject({ userId: 'spotify_user_1' });
  });

  it('rejects an unknown state', async () => {
    const auth = setup();
    auth.startAuth(REDIRECT);
    await expect(
      auth.completeAuth({ callbackUrl: `${REDIRECT}?code=abc&state=nope` }, { kind: 'system' }),
    ).rejects.toThrow(/state/i);
    expect(mock.state.tokenRequests).toHaveLength(0);
  });

  it('state is single-use', async () => {
    const { auth, state } = await connect();
    const before = mock.state.tokenRequests.length;
    await expect(auth.completeAuth({ code: 'abc', state }, { kind: 'system' })).rejects.toThrow(/state/i);
    expect(mock.state.tokenRequests).toHaveLength(before);
  });

  it('rejects an expired state (10 minutes)', async () => {
    const auth = setup();
    const { state } = auth.startAuth(REDIRECT);
    clock = new Date(clock.getTime() + 10 * 60_000 + 1);
    await expect(auth.completeAuth({ code: 'abc', state }, { kind: 'system' })).rejects.toThrow(/expired/i);
  });

  it('rejects a callback carrying an OAuth error or no code', async () => {
    const auth = setup();
    let { state } = auth.startAuth(REDIRECT);
    await expect(
      auth.completeAuth({ callbackUrl: `${REDIRECT}?error=access_denied&state=${state}` }, { kind: 'system' }),
    ).rejects.toThrow(/access_denied/);
    ({ state } = auth.startAuth(REDIRECT));
    await expect(auth.completeAuth({ callbackUrl: `${REDIRECT}?state=${state}` }, { kind: 'system' })).rejects.toThrow(/code/i);
    await expect(auth.completeAuth({ callbackUrl: 'not a url' }, { kind: 'system' })).rejects.toThrow(/URL/);
  });
});

describe('forceRefresh', () => {
  it('refreshes even when the stored token is not near expiry', async () => {
    const { auth } = await connect();
    expect(await auth.forceRefresh()).toBe('access-2');
    expect(mock.state.tokenRequests).toHaveLength(2);
    expect(await auth.getAccessToken()).toBe('access-2');
  });
});

describe('getAccessToken', () => {
  it('returns the stored token while more than 60 s remain', async () => {
    const { auth } = await connect();
    clock = new Date(clock.getTime() + 3600_000 - 61_000);
    expect(await auth.getAccessToken()).toBe('access-1');
    expect(mock.state.tokenRequests).toHaveLength(1);
  });

  it('refreshes when under 60 s remain and stores the new expiry', async () => {
    const { auth } = await connect();
    clock = new Date(clock.getTime() + 3600_000 - 59_000);
    expect(await auth.getAccessToken()).toBe('access-2');
    expect(mock.state.tokenRequests[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'client-abc' });
    expect(secrets.get('spotify.refreshToken')).toBe('refresh-1');
    expect(secrets.get('spotify.accessTokenExpiresAt')).toBe(String(clock.getTime() + 3600_000));
  });

  it('stores a rotated refresh token', async () => {
    const { auth } = await connect();
    mock.state.rotateRefreshToken = true;
    clock = new Date(clock.getTime() + 3600_000);
    await auth.getAccessToken();
    expect(secrets.get('spotify.refreshToken')).toBe('refresh-2');
  });

  it('concurrent callers share one refresh', async () => {
    const { auth } = await connect();
    clock = new Date(clock.getTime() + 3600_000);
    const tokens = await Promise.all([auth.getAccessToken(), auth.getAccessToken(), auth.getAccessToken()]);
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2']);
    expect(mock.state.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1);
  });

  it('failRefresh throws SpotifyAuthBrokenError and audits once, never leaking tokens', async () => {
    const { auth } = await connect();
    mock.state.failRefresh = true;
    clock = new Date(clock.getTime() + 3600_000);
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(SpotifyAuthBrokenError);
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(SpotifyAuthBrokenError);
    const broken = queryAudit(db, { limit: 10, action: 'connection.spotify_broken' }).items;
    expect(broken).toHaveLength(1);
    expect(broken[0]!.actor).toEqual({ kind: 'system' });
    expect(JSON.stringify(broken)).not.toMatch(/access-|refresh-/);
    expect(auditActions()).toContain('connection.spotify_connected');
  });

  it('never connected: throws SpotifyAuthBrokenError without auditing', async () => {
    await expect(setup().getAccessToken()).rejects.toBeInstanceOf(SpotifyAuthBrokenError);
    expect(auditActions()).not.toContain('connection.spotify_broken');
  });

  async function expectTransient(arrange: () => void, retryAfterMs?: number) {
    const { auth } = await connect();
    clock = new Date(clock.getTime() + 3600_000);
    arrange();
    const err = await auth.getAccessToken().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpotifyUnavailableError);
    expect((err as SpotifyUnavailableError).retryAfterMs).toBe(retryAfterMs);
    expect(auditActions()).not.toContain('connection.spotify_broken');
    expect(secrets.get('spotify.refreshToken')).toBe('refresh-1');
    expect(secrets.get('spotify.accessToken')).toBe('access-1');
    // and it recovers on the next call
    expect(await auth.getAccessToken()).toBe('access-2');
    return err as SpotifyUnavailableError;
  }

  it('a network failure during refresh is transient, with cause', async () => {
    const err = await expectTransient(() => {
      mock.state.failNetworkNext = true;
    });
    expect(err.cause).toBeDefined();
  });

  it('a 503 from the token endpoint is transient', async () => {
    await expectTransient(() => {
      mock.state.tokenStatusNext = 503;
    });
  });

  it('a 429 from the token endpoint is transient and carries Retry-After', async () => {
    await expectTransient(() => {
      mock.state.tokenStatusNext = 429;
    }, 2000);
  });
});

describe('account guard and return destination', () => {
  const withSettings = () => {
    const settings = createSettings(db);
    return { settings, auth: createSpotifyAuth({ db, secrets, settings, now: () => clock }) };
  };
  const finish = (auth: ReturnType<typeof setup>, returnTo?: 'setup' | 'settings') => {
    const { state } = auth.startAuth(REDIRECT, returnTo);
    return auth.completeAuth({ callbackUrl: `${REDIRECT}?code=abc&state=${state}` }, { kind: 'system' });
  };
  const addMapping = () =>
    db.insert(mappings).values({ id: 'm1', type: 'songbook', name: 'M', serviceTypeId: 'st', spotifyPlaylistId: 'sp1' }).run();

  it('refuses a different Spotify account while playlists exist', async () => {
    const { settings, auth } = withSettings();
    settings.set('spotifyUserId', 'old-user', { kind: 'system' });
    secrets.set('spotify.refreshToken', 'old-refresh');
    addMapping();
    mock.state.me = { id: 'new-user', display_name: 'New Person' };
    const err = await finish(auth).catch((e) => e);
    expect(err).toBeInstanceOf(SpotifyAccountMismatchError);
    expect(err.displayName).toBe('New Person');
    expect(secrets.get('spotify.refreshToken')).toBe('old-refresh');
    expect(settings.get('spotifyUserId')).toBe('old-user');
  });

  it('audits a refused account switch', async () => {
    const { settings, auth } = withSettings();
    settings.set('spotifyUserId', 'old-user', { kind: 'system' });
    addMapping();
    mock.state.me = { id: 'new-user', display_name: 'New Person' };
    await finish(auth).catch(() => undefined);
    const rows = queryAudit(db, { limit: 50 }).items.filter((i) => i.action === 'connection.spotify_refused');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'spotify', after: { attemptedUserId: 'new-user', attemptedDisplayName: 'New Person' } });
  });

  it('allows a different account when there are no playlists', async () => {
    const { settings, auth } = withSettings();
    settings.set('spotifyUserId', 'old-user', { kind: 'system' });
    mock.state.me = { id: 'new-user', display_name: 'New Person' };
    await expect(finish(auth)).resolves.toMatchObject({ userId: 'new-user' });
    expect(settings.get('spotifyUserId')).toBe('new-user');
  });

  it('learns the account on first sign-in', async () => {
    const { settings, auth } = withSettings();
    expect(settings.get('spotifyUserId')).toBeNull();
    const r = await finish(auth);
    expect(settings.get('spotifyUserId')).toBe(r.userId);
  });

  it('returns the returnTo given at start', async () => {
    const { auth } = withSettings();
    expect((await finish(auth, 'settings')).returnTo).toBe('settings');
    expect((await finish(auth)).returnTo).toBe('setup');
  });
});
