import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { mappings, secrets as secretsTable } from '../../../src/server/db/schema.js';
import { PCO_TOKEN_PAGE_URL } from '../../../src/server/pco/http.js';
import { PCO_MOCK_BASE } from '../../mocks/pco.js';
import { SPOTIFY_API_BASE } from '../../mocks/spotify.js';
import {
  buildRouteTestApp,
  connectPco,
  connectSpotify,
  OWNER,
  sessionCookieOf,
  setupOwner,
  useMockServers,
} from '../../helpers/app.js';

const { sp, server } = useMockServers();

describe('setup flow', () => {
  it('runs owner → PCO → Spotify → complete end to end against the mocks', async () => {
    const { app, services } = await buildRouteTestApp();
    const status = async () => (await app.inject({ method: 'GET', url: '/api/setup/status' })).json();

    expect(await status()).toEqual({ needsOwner: true, pcoConnected: false, spotifyConnected: false, setupComplete: false });

    const ownerRes = await app.inject({ method: 'POST', url: '/api/setup/owner', payload: OWNER });
    expect(ownerRes.statusCode).toBe(201);
    expect(ownerRes.json()).toMatchObject({ email: OWNER.email, role: 'owner' });
    expect(String(ownerRes.headers['set-cookie'])).toMatch(/^sid=.+HttpOnly; SameSite=Lax/);
    const cookie = sessionCookieOf(ownerRes);
    expect((await status()).needsOwner).toBe(false);

    const pcoRes = await app.inject({
      method: 'PUT',
      url: '/api/connections/pco',
      headers: { cookie },
      payload: { appId: 'app-id', secret: 'pco-secret' },
    });
    expect(pcoRes.statusCode).toBe(200);
    expect(pcoRes.json()).toEqual({ connected: true, orgName: 'Riverside Example Church', timeZone: 'America/Chicago' });
    expect(services.settings.get('orgTimeZone')).toBe('America/Chicago');
    expect(services.secrets.get('pco.secret')).toBe('pco-secret');
    expect((await status()).pcoConnected).toBe(true);

    await app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const start = await app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } });
    expect(start.statusCode).toBe(200);
    const s = start.json<{ authorizeUrl: string; redirectUri: string; mode: string }>();
    expect(s.mode).toBe('paste');
    expect(s.redirectUri).toBe('http://127.0.0.1:8888/callback');
    const state = new URL(s.authorizeUrl).searchParams.get('state');
    const complete = await app.inject({
      method: 'POST',
      url: '/api/connections/spotify/complete',
      headers: { cookie },
      payload: { callbackUrl: `http://127.0.0.1:8888/callback?code=abc&state=${state}` },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toEqual({ connected: true, displayName: 'Example Worship' });
    expect((await status()).spotifyConnected).toBe(true);

    const conns = await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie } });
    expect(conns.json()).toEqual({
      pco: {
        connected: true,
        orgName: 'Riverside Example Church',
        needsReconnect: false,
        versionUnsupported: false,
        tokenPageUrl: PCO_TOKEN_PAGE_URL,
        appId: 'app-id',
      },
      spotify: {
        appConfigured: true,
        clientId: 'client-id',
        connected: true,
        displayName: 'Example Worship',
        needsReconnect: false,
        premiumRequired: true,
        redirectUri: 'http://127.0.0.1:8888/callback',
        mode: 'paste',
      },
    });
    expect(conns.json().spotify).not.toHaveProperty('product');
    // Only the IDs: neither secret is ever sent.
    expect(conns.body).not.toContain('pco-secret');
    expect(conns.body).not.toContain('client-secret');

    const done = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie } });
    expect(done.statusCode).toBe(200);
    expect(await status()).toEqual({ needsOwner: false, pcoConnected: true, spotifyConnected: true, setupComplete: true });
  });

  it('setup complete with no body leaves reportingEnabled and reportingNoticeSeen untouched', async () => {
    const { app, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    await connectSpotify(app, cookie);
    const before = services.settings.get('reportingEnabled');
    const res = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(services.settings.get('setupComplete')).toBe(true);
    expect(services.settings.get('reportingNoticeSeen')).toBe(false);
    expect(services.settings.get('reportingEnabled')).toBe(before);
  });

  it('setup complete records the reporting choice and marks the notice seen', async () => {
    for (const [payload, enabled] of [[{ reportingEnabled: true }, true], [{ reportingEnabled: false }, false]] as const) {
      const { app, services } = await buildRouteTestApp();
      const cookie = await setupOwner(app);
      await connectPco(app, cookie);
      await connectSpotify(app, cookie);
      const res = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie }, ...(payload ? { payload } : {}) });
      expect(res.statusCode).toBe(200);
      expect(services.settings.get('reportingEnabled')).toBe(enabled);
      expect(services.settings.get('reportingNoticeSeen')).toBe(true);
    }
  });

  it('setup complete leaves reporting alone when forced off, and rejects unknown body keys', async () => {
    const { app, services } = await buildRouteTestApp({ config: { reportingForcedOff: true } });
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    await connectSpotify(app, cookie);
    const bad = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie }, payload: { nope: 1 } });
    expect(bad.statusCode).toBe(400);
    const res = await app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie }, payload: { reportingEnabled: true } });
    expect(res.statusCode).toBe(200);
    expect(services.settings.get('reportingNoticeSeen')).toBe(false);
    expect(services.settings.get('reportingEnabled')).toBe(true);
  });

  it('a repeat setup complete never flips an earlier opt-out back on', async () => {
    const { app, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    await connectSpotify(app, cookie);
    const post = (payload?: object) =>
      app.inject({ method: 'POST', url: '/api/setup/complete', headers: { cookie }, ...(payload ? { payload } : {}) });
    expect((await post({ reportingEnabled: false })).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(200);
    expect((await post({ reportingEnabled: true })).statusCode).toBe(200);
    expect(services.settings.get('reportingEnabled')).toBe(false);
  });

  it('refuses a second owner with 403', async () => {
    const { app } = await buildRouteTestApp();
    await setupOwner(app);
    const res = await app.inject({ method: 'POST', url: '/api/setup/owner', payload: { email: 'x@example.org', password: 'another long one' } });
    expect(res.statusCode).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('400s an invalid owner body and a weak password', async () => {
    const { app } = await buildRouteTestApp();
    expect((await app.inject({ method: 'POST', url: '/api/setup/owner', payload: { email: 'a@b.c' } })).statusCode).toBe(400);
    const weak = await app.inject({ method: 'POST', url: '/api/setup/owner', payload: { email: 'a@b.co', password: 'short' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().code).toBe('weak_password');
  });

  it('rejects PCO credentials Planning Center refuses: 400, nothing stored, no audit', async () => {
    const { app, db, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    server.use(http.get(`${PCO_MOCK_BASE}/services/v2`, () => HttpResponse.json({ errors: [] }, { status: 401 })));
    const res = await app.inject({
      method: 'PUT',
      url: '/api/connections/pco',
      headers: { cookie },
      payload: { appId: 'bad', secret: 'bad' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'pco_auth_failed' });
    expect(res.json().error).toMatch(/client ID and secret/);
    expect(services.pcoConnected()).toBe(false);
    expect(db.select().from(secretsTable).all()).toEqual([]);
    expect(queryAudit(db, { action: 'connection.pco_set', limit: 10 }).items).toEqual([]);
  });

  it('requires a session for everything but the public routes', async () => {
    const { app } = await buildRouteTestApp();
    for (const [method, url] of [
      ['GET', '/api/connections'],
      ['PUT', '/api/connections/pco'],
      ['PUT', '/api/connections/spotify/app'],
      ['POST', '/api/connections/spotify/start'],
      ['POST', '/api/connections/spotify/complete'],
      ['GET', '/api/pco/service-types'],
      ['GET', '/api/pco/service-types/100/plans'],
      ['GET', '/api/spotify/playlists'],
      ['GET', '/api/mappings'],
      ['POST', '/api/mappings'],
      ['PATCH', '/api/mappings/x'],
      ['DELETE', '/api/mappings/x'],
      ['POST', '/api/mappings/x/pin'],
      ['POST', '/api/mappings/x/choose-plan'],
      ['POST', '/api/mappings/x/recreate-playlist'],
      ['POST', '/api/setup/complete'],
    ] as const) {
      const res = await app.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).statusCode).toBe(200);
  });

  it('audits the connection changes with the user as actor, without secrets', async () => {
    const { app, db } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    await connectSpotify(app, cookie);
    const entries = queryAudit(db, { limit: 50 }).items;
    const userActions = entries.filter((e) => e.actor.kind === 'user').map((e) => e.action);
    expect(userActions).toEqual(
      expect.arrayContaining(['connection.pco_set', 'connection.spotify_app_set', 'connection.spotify_connected', 'settings.changed']),
    );
    const dump = JSON.stringify(entries);
    expect(dump).not.toContain('pco-secret');
    expect(dump).not.toContain('client-secret');
  });
});

describe('CSRF guard', () => {
  it('415s a non-JSON body on an /api write, even to a body-less route', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/connections/spotify/start',
      headers: { cookie, 'content-type': 'text/plain' },
      payload: 'hello',
    });
    expect(res.statusCode).toBe(415);
    const form = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=a&password=b',
    });
    expect(form.statusCode).toBe(415);
  });

  it('403s a cross-origin write with a cookie; allows same origin, the public URL origin and API-key-only requests', async () => {
    const { app } = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org' } });
    const cookie = await setupOwner(app);
    const write = (headers: Record<string, string>) =>
      app.inject({ method: 'PUT', url: '/api/connections/spotify/app', headers, payload: { clientId: 'c', clientSecret: 's' } });

    const cross = await write({ cookie, origin: 'https://evil.example' });
    expect(cross.statusCode).toBe(403);
    expect(cross.json().code).toBe('bad_origin');
    expect((await write({ cookie, origin: 'null' })).statusCode).toBe(403);

    expect((await write({ cookie, origin: 'http://localhost' })).statusCode).toBe(200); // inject's Host is localhost:80
    expect((await write({ cookie, origin: 'https://sync.example.org' })).statusCode).toBe(200);
    expect((await write({ cookie })).statusCode).toBe(200);
    // API-key-only request: Origin not checked (it then fails auth here because this route is session-only).
    expect((await write({ 'x-api-key': 'k', origin: 'https://evil.example' })).statusCode).toBe(401);
  });

  it('GET /connections reports the redirect URI and sign-in mode the start route will use', async () => {
    const plain = await buildRouteTestApp();
    const plainCookie = await setupOwner(plain.app);
    const a = (await plain.app.inject({ method: 'GET', url: '/api/connections', headers: { cookie: plainCookie } })).json();
    expect(a.spotify).toMatchObject({ redirectUri: 'http://127.0.0.1:8888/callback', mode: 'paste' });

    const pub = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org' } });
    const pubCookie = await setupOwner(pub.app);
    const b = (await pub.app.inject({ method: 'GET', url: '/api/connections', headers: { cookie: pubCookie } })).json();
    expect(b.spotify).toMatchObject({ redirectUri: 'https://sync.example.org/callback', mode: 'direct' });
    await pub.app.inject({ method: 'PUT', url: '/api/connections/spotify/app', headers: { cookie: pubCookie }, payload: { clientId: 'c', clientSecret: 's' } });
    const start = (await pub.app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie: pubCookie } })).json();
    expect({ redirectUri: start.redirectUri, mode: start.mode }).toEqual({ redirectUri: b.spotify.redirectUri, mode: b.spotify.mode });
  });

  it('leaves GET /callback alone', async () => {
    const { app } = await buildRouteTestApp();
    const res = await app.inject({ method: 'GET', url: '/callback?code=x&state=y', headers: { origin: 'https://evil.example' } });
    expect(res.statusCode).toBe(302);
  });
});

describe('Spotify connection', () => {
  it('start needs the app credentials first', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('spotify_app_not_configured');
  });

  it('uses the direct flow over HTTPS and GET /callback completes and redirects to /setup', async () => {
    const { app, services } = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org' } });
    const cookie = await setupOwner(app);
    await app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const start = (await app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } })).json();
    expect(start.mode).toBe('direct');
    expect(start.redirectUri).toBe('https://sync.example.org/callback');
    const state = new URL(start.authorizeUrl).searchParams.get('state');
    const cb = await app.inject({ method: 'GET', url: `/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/setup');
    expect(services.secrets.get('spotify.refreshToken')).not.toBeNull();
  });

  it('GET /callback errors redirect with a fixed code, never provider text', async () => {
    const { app } = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org' } });
    const cookie = await setupOwner(app);
    await app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const start = (await app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } })).json();
    const state = new URL(start.authorizeUrl).searchParams.get('state');
    const denied = await app.inject({ method: 'GET', url: `/callback?error=access_denied%3Cscript%3E&state=${state}` });
    expect(denied.statusCode).toBe(302);
    expect(denied.headers.location).toBe('/setup?spotifyError=denied');
    const stale = await app.inject({ method: 'GET', url: '/callback?code=abc&state=unknown' });
    expect(stale.headers.location).toBe('/setup?spotifyError=failed');
  });

  describe('return destination and account guard', () => {
    const direct = async () => {
      const t = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org' } });
      const cookie = await setupOwner(t.app);
      await t.app.inject({
        method: 'PUT',
        url: '/api/connections/spotify/app',
        headers: { cookie },
        payload: { clientId: 'client-id', clientSecret: 'client-secret' },
      });
      const start = async (payload?: unknown) =>
        t.app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie }, ...(payload ? { payload } : {}) });
      const stateOf = async (payload?: unknown) =>
        new URL((await start(payload)).json().authorizeUrl).searchParams.get('state');
      return { ...t, cookie, start, stateOf };
    };
    const strand = (t: Awaited<ReturnType<typeof direct>>) => {
      t.services.settings.set('spotifyUserId', 'someone-else', { kind: 'system' });
      t.services.db.insert(mappings).values({ id: 'm1', type: 'songbook', name: 'M', serviceTypeId: 'st', spotifyPlaylistId: 'sp1' }).run();
    };

    it('redirects to Settings when the flow started there, and on failure keeps that destination', async () => {
      const t = await direct();
      const ok = await t.app.inject({ method: 'GET', url: `/callback?code=abc&state=${await t.stateOf({ returnTo: 'settings' })}` });
      expect(ok.statusCode).toBe(302);
      expect(ok.headers.location).toBe('/settings?tab=connections');
      const denied = await t.app.inject({ method: 'GET', url: `/callback?error=access_denied&state=${await t.stateOf({ returnTo: 'settings' })}` });
      expect(denied.headers.location).toBe('/settings?tab=connections&spotifyError=denied');
      const bad = await t.app.inject({ method: 'GET', url: `/callback?state=${await t.stateOf({ returnTo: 'settings' })}` });
      expect(bad.headers.location).toBe('/settings?tab=connections&spotifyError=failed');
    });

    describe('return cookie', () => {
      const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie'] ?? '');

      it('start with returnTo settings sets pps_spotify_return, and setup/none clears it', async () => {
        const t = await direct();
        const set = cookieOf(await t.start({ returnTo: 'settings' }));
        expect(set).toContain('pps_spotify_return=settings');
        expect(set).toContain('HttpOnly');
        expect(set).toContain('SameSite=Lax');
        expect(set).toContain('Path=/callback');
        expect(set).toContain('Max-Age=3600');
        expect(cookieOf(await t.start({ returnTo: 'setup' }))).toMatch(/pps_spotify_return=;.*Max-Age=0/);
        expect(cookieOf(await t.start())).toMatch(/pps_spotify_return=;.*Max-Age=0/);
      });

      it('an unknown or expired state falls back to the cookie, and always clears it', async () => {
        const t = await direct();
        const res = await t.app.inject({ method: 'GET', url: '/callback?code=x&state=unknown', headers: { cookie: 'pps_spotify_return=settings' } });
        expect(res.headers.location).toBe('/settings?tab=connections&spotifyError=failed');
        expect(cookieOf(res)).toMatch(/pps_spotify_return=;.*Path=\/callback.*Max-Age=0/);
      });

      it('accepts only the exact values setup/settings from the cookie', async () => {
        const t = await direct();
        const odd = await t.app.inject({ method: 'GET', url: '/callback?code=x&state=unknown', headers: { cookie: 'pps_spotify_return=elsewhere' } });
        expect(odd.headers.location).toBe('/setup?spotifyError=failed');
        const none = await t.app.inject({ method: 'GET', url: '/callback?code=x&state=unknown' });
        expect(none.headers.location).toBe('/setup?spotifyError=failed');
        expect(cookieOf(none)).toContain('Max-Age=0');
      });

      it('a known state wins over the cookie', async () => {
        const t = await direct();
        const res = await t.app.inject({
          method: 'GET',
          url: `/callback?code=abc&state=${await t.stateOf({ returnTo: 'setup' })}`,
          headers: { cookie: 'pps_spotify_return=settings' },
        });
        expect(res.headers.location).toBe('/setup');
      });
    });

    it('reports a different account as spotifyError=account', async () => {
      const t = await direct();
      strand(t);
      const cb = await t.app.inject({ method: 'GET', url: `/callback?code=abc&state=${await t.stateOf({ returnTo: 'settings' })}` });
      expect(cb.headers.location).toBe('/settings?tab=connections&spotifyError=account');
      const setup = await t.app.inject({ method: 'GET', url: `/callback?code=abc&state=${await t.stateOf()}` });
      expect(setup.headers.location).toBe('/setup?spotifyError=account');
    });

    it('POST complete maps a different account to 409 spotify_account_mismatch', async () => {
      const t = await direct();
      strand(t);
      const state = await t.stateOf();
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/connections/spotify/complete',
        headers: { cookie: t.cookie },
        payload: { callbackUrl: `http://127.0.0.1:8888/callback?code=abc&state=${state}` },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('spotify_account_mismatch');
    });

    it('rejects an unknown returnTo with 400', async () => {
      const t = await direct();
      expect((await t.start({ returnTo: 'elsewhere' })).statusCode).toBe(400);
    });

    it('GET /api/connections shows the client ID but never a secret', async () => {
      const t = await direct();
      const body = (await t.app.inject({ method: 'GET', url: '/api/connections', headers: { cookie: t.cookie } })).json();
      expect(body.spotify.clientId).toBe('client-id');
      expect(JSON.stringify(body)).not.toContain('client-secret');
    });
  });

  it('a bad pasted callback URL is a 400', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/connections/spotify/complete',
      headers: { cookie },
      payload: { callbackUrl: 'not a url' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('spotify_auth_failed');
  });

  it('maps a broken Spotify sign-in to 409 spotify_reconnect_required and an outage to 503', async () => {
    const { app, clock } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectSpotify(app, cookie);

    server.use(http.get(`${SPOTIFY_API_BASE}/v1/me`, () => HttpResponse.json({}, { status: 503 })));
    const down = await app.inject({ method: 'GET', url: '/api/spotify/playlists', headers: { cookie } });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ code: 'spotify_unavailable', retryAfterMs: null });
    server.resetHandlers();

    clock.now = new Date(clock.now.getTime() + 2 * 3_600_000); // access token expired
    sp.state.failRefresh = true;
    const broken = await app.inject({ method: 'GET', url: '/api/spotify/playlists', headers: { cookie } });
    expect(broken.statusCode).toBe(409);
    expect(broken.json().code).toBe('spotify_reconnect_required');
    const conns = (await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie } })).json();
    expect(conns.spotify).toMatchObject({ connected: true, needsReconnect: true });
  });

  it('changing the Spotify client ID clears the old tokens', async () => {
    const { app, services } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectSpotify(app, cookie);
    await app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'other-client', clientSecret: 'other-secret' },
    });
    expect(services.secrets.get('spotify.refreshToken')).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).json().spotifyConnected).toBe(false);
  });
});

describe('PCO browse', () => {
  it('lists service types and plans (GET only)', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    const types = await app.inject({ method: 'GET', url: '/api/pco/service-types', headers: { cookie } });
    expect(types.json()).toEqual([
      { id: '100', name: 'Sunday Morning' },
      { id: '101', name: 'Wednesday Night' },
    ]);
    const plans = await app.inject({
      method: 'GET',
      url: '/api/pco/service-types/100/plans?from=2025-12-01T00:00:00Z&to=2026-01-31T00:00:00Z',
      headers: { cookie },
    });
    expect(plans.statusCode).toBe(200);
    expect(Array.isArray(plans.json())).toBe(true);
    const bad = await app.inject({ method: 'GET', url: '/api/pco/service-types/100/plans?from=nope', headers: { cookie } });
    expect(bad.statusCode).toBe(400);
  });

  it('502 pco_unavailable when Planning Center cannot be reached or answers with something that is not JSON', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    for (const respond of [() => HttpResponse.error(), () => new HttpResponse('<html>maintenance', { status: 200 })]) {
      server.use(http.get(`${PCO_MOCK_BASE}/services/v2/service_types`, respond));
      const res = await app.inject({ method: 'GET', url: '/api/pco/service-types', headers: { cookie } });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ code: 'pco_unavailable' });
      server.resetHandlers();
    }
  });

  it('409 pco_not_connected before PCO is set up', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'GET', url: '/api/pco/service-types', headers: { cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('pco_not_connected');
  });
});
