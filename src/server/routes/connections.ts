import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, type Actor } from '../audit/audit.js';
import { getSession, readSessionToken } from '../auth/sessions.js';
import { mappings } from '../db/schema.js';
import { PCO_TOKEN_PAGE_URL, PcoAuthError, PcoHttpError, PcoVersionUnsupportedError } from '../pco/http.js';
import { redirectUriFor, returnToOf, SpotifyAccountMismatchError, SpotifyAuthBrokenError, SpotifyUnavailableError } from '../spotify/auth.js';
import { PREMIUM_REQUIRED } from '../spotify/client.js';
import { isSecure, type RouteCtx } from './context.js';
import { ApiError } from './errors.js';

/** PCO IDs are numeric strings; Spotify IDs are base62. Both are interpolated into URL paths, so keep them tight. */
export const pcoId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid id');
export const spotifyId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid id');

const DAY_MS = 86_400_000;
const MAX_PLAN_RANGE_MS = 400 * DAY_MS;

const pcoCredsSchema = z.object({ appId: z.string().trim().min(1).max(256), secret: z.string().trim().min(1).max(256) });
const spotifyAppSchema = z.object({
  clientId: z.string().trim().min(1).max(128),
  clientSecret: z.string().trim().min(1).max(128),
});
const startSchema = z.object({ returnTo: z.enum(['setup', 'settings']).optional() }).optional();
const completeSchema = z.object({ callbackUrl: z.string().min(1).max(4096) });
const plansQuery = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });

const SPOTIFY_TOKEN_KEYS = ['spotify.refreshToken', 'spotify.accessToken', 'spotify.accessTokenExpiresAt'] as const;

const RETURN_COOKIE = 'pps_spotify_return';
const RETURN_COOKIE_MAX_AGE_S = 3600;

/** Remembers where a sign-in started, for the case where its pending state has timed out before the callback. */
const returnCookie = (value: 'settings', secure: boolean) =>
  `${RETURN_COOKIE}=${value}; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=${RETURN_COOKIE_MAX_AGE_S}${secure ? '; Secure' : ''}`;
const clearReturnCookie = (secure: boolean) =>
  `${RETURN_COOKIE}=; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

/** Only the exact values we set are trusted; anything else is ignored. */
function readReturnCookie(cookieHeader: string | undefined): 'setup' | 'settings' | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === RETURN_COOKIE) {
      const v = part.slice(i + 1).trim();
      return v === 'setup' || v === 'settings' ? v : null;
    }
  }
  return null;
}

const returnPath = (returnTo: 'setup' | 'settings') => (returnTo === 'settings' ? '/settings?tab=connections' : '/setup');

/**
 * The Spotify redirect URI for this request and how the browser gets back: HTTPS when the public URL is HTTPS or
 * this request came over HTTPS (built-in TLS, or a trusted proxy's X-Forwarded-Proto when TRUST_PROXY is on:
 * Fastify's trustProxy sets req.protocol and req.host) lands on /callback directly; otherwise the user pastes the
 * address back. Shared by GET /connections (shown before sign-in) and the start route.
 */
function spotifyRedirect(ctx: RouteCtx, req: FastifyRequest): { redirectUri: string; mode: 'direct' | 'paste' } {
  const redirectUri = redirectUriFor(ctx.config, req.protocol === 'https', req.host);
  return { redirectUri, mode: redirectUri.startsWith('https://') ? 'direct' : 'paste' };
}

export function registerConnectionRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db, secrets, settings } = s;
  const { requireUser } = ctx.guards;
  const spotifyConnected = () => secrets.get('spotify.refreshToken') !== null;

  app.get('/api/connections', { preHandler: requireUser }, async (req) => {
    const pco = {
      connected: s.pcoConnected(),
      orgName: null as string | null,
      needsReconnect: false,
      /** Planning Center retired the API version this release uses: update the app (no new credentials needed). */
      versionUnsupported: false,
      tokenPageUrl: PCO_TOKEN_PAGE_URL,
      // The application ID names the token, like a username; the secret never leaves the server.
      appId: secrets.get('pco.appId'),
    };
    // Stored but undecryptable (secret.key changed or lost): ask for the credentials again.
    if (!pco.connected && (secrets.has('pco.appId') || secrets.has('pco.secret'))) pco.needsReconnect = true;
    if (pco.connected) {
      try {
        const org = await s.pco().getOrganization();
        pco.orgName = org.name;
        // Installs from before pcoOrgId existed learn it here, so a later credential change can be checked.
        if (settings.get('pcoOrgId') === null) settings.set('pcoOrgId', org.id, { kind: 'system' });
      } catch (e) {
        if (e instanceof PcoAuthError) pco.needsReconnect = true;
        else if (e instanceof PcoVersionUnsupportedError) pco.versionUnsupported = true;
        else req.log.warn({ err: e }, 'Planning Center status probe failed');
      }
    }
    const spotify = {
      appConfigured: secrets.get('spotify.clientId') !== null,
      // The client ID is public (it is in the authorize URL); the secret never leaves the server.
      clientId: secrets.get('spotify.clientId'),
      connected: spotifyConnected(),
      displayName: null as string | null,
      needsReconnect: false,
      // Spotify no longer reports the account's product; the UI shows a static Premium note.
      premiumRequired: PREMIUM_REQUIRED,
      // What to register in the Spotify developer dashboard (the same value the start route uses).
      ...spotifyRedirect(ctx, req),
    };
    // Stored but undecryptable refresh token (secret.key changed or lost): sign in again.
    spotify.needsReconnect ||= !spotify.connected && secrets.has('spotify.refreshToken');
    if (spotify.connected) {
      try {
        const me = await s.spotify.me();
        spotify.displayName = me.displayName;
        // Installs from before spotifyUserId existed learn it here, so a later sign-in can be checked.
        if (settings.get('spotifyUserId') === null) settings.set('spotifyUserId', me.id, { kind: 'system' });
      } catch (e) {
        if (e instanceof SpotifyAuthBrokenError) spotify.needsReconnect = true;
        else req.log.warn({ err: e }, 'Spotify status probe failed');
      }
    }
    return { pco, spotify };
  });

  app.put('/api/connections/pco', { preHandler: requireUser }, async (req) => {
    const creds = pcoCredsSchema.parse(req.body);
    let org: { id: string; name: string; timeZone: string };
    try {
      org = await s.pcoFor(creds).getOrganization(); // GET only
    } catch (e) {
      if (e instanceof PcoAuthError) {
        throw new ApiError(400, 'pco_auth_failed', 'Planning Center rejected these credentials. Check the client ID and secret.');
      }
      if (e instanceof PcoVersionUnsupportedError) {
        throw new ApiError(
          502,
          'pco_version_unsupported',
          'Planning Center no longer supports the API version this release uses. Update PCO Playlist Sync; your credentials are fine.',
        );
      }
      if (e instanceof PcoHttpError) throw new ApiError(502, 'pco_unavailable', 'Could not reach Planning Center; try again shortly');
      throw e;
    }
    // Playlists are linked by Planning Center IDs, which only exist in their own organization. A token for another
    // organization would strand every mapping, so it is refused while any exist; nothing is changed.
    const knownOrg = settings.get('pcoOrgId');
    if (knownOrg !== null && knownOrg !== org.id && db.select({ id: mappings.id }).from(mappings).limit(1).get()) {
      audit(db, {
        actor: req.actor!,
        action: 'connection.pco_refused',
        targetType: 'pco',
        targetId: org.id,
        after: { orgName: org.name },
      });
      throw new ApiError(
        409,
        'pco_org_mismatch',
        `These credentials belong to a different Planning Center organization (${org.name}). Your playlists are linked to the current one, so nothing was changed. Create the token while signed in to the same organization.`,
      );
    }
    secrets.set('pco.appId', creds.appId);
    secrets.set('pco.secret', creds.secret);
    try {
      if (settings.get('orgTimeZone') !== org.timeZone) settings.set('orgTimeZone', org.timeZone, req.actor!);
    } catch {
      req.log.warn({ timeZone: org.timeZone }, 'PCO organization time zone is not a valid IANA zone; keeping the current one');
    }
    if (knownOrg !== org.id) settings.set('pcoOrgId', org.id, req.actor!);
    audit(db, {
      actor: req.actor!,
      action: 'connection.pco_set',
      targetType: 'pco',
      targetId: org.id,
      after: { orgId: org.id, orgName: org.name, timeZone: org.timeZone },
    });
    return { connected: true, orgName: org.name, timeZone: settings.get('orgTimeZone') };
  });

  app.put('/api/connections/spotify/app', { preHandler: requireUser }, async (req) => {
    const { clientId, clientSecret } = spotifyAppSchema.parse(req.body);
    const before = secrets.get('spotify.clientId');
    secrets.set('spotify.clientId', clientId);
    secrets.set('spotify.clientSecret', clientSecret);
    // Tokens belong to the old app; a different client ID means signing in again.
    const changed = before !== null && before !== clientId;
    if (changed) for (const k of SPOTIFY_TOKEN_KEYS) secrets.delete(k);
    audit(db, {
      actor: req.actor!,
      action: 'connection.spotify_app_set',
      targetType: 'spotify',
      before: { clientId: before },
      after: { clientId, tokensCleared: changed },
    });
    return { appConfigured: true, connected: spotifyConnected() };
  });

  app.post('/api/connections/spotify/start', { preHandler: requireUser }, async (req, reply) => {
    if (!secrets.get('spotify.clientId')) {
      throw new ApiError(409, 'spotify_app_not_configured', 'Enter the Spotify app client ID first');
    }
    const { redirectUri, mode } = spotifyRedirect(ctx, req);
    const body = startSchema.parse(req.body);
    const { authorizeUrl } = s.spotifyAuth.startAuth(redirectUri, body?.returnTo);
    const secure = isSecure(req, ctx.config);
    reply.header('set-cookie', body?.returnTo === 'settings' ? returnCookie('settings', secure) : clearReturnCookie(secure));
    return { authorizeUrl, redirectUri, mode };
  });

  app.post('/api/connections/spotify/complete', { preHandler: requireUser }, async (req) => {
    const { callbackUrl } = completeSchema.parse(req.body);
    try {
      const { displayName } = await s.spotifyAuth.completeAuth({ callbackUrl }, req.actor!);
      return { connected: true, displayName };
    } catch (e) {
      if (e instanceof SpotifyUnavailableError) throw e;
      if (e instanceof SpotifyAccountMismatchError) throw new ApiError(409, 'spotify_account_mismatch', e.message);
      throw new ApiError(400, 'spotify_auth_failed', e instanceof Error ? e.message : 'Spotify sign-in failed');
    }
  });

  // Browser redirect target for the HTTPS ("direct") flow. Public: the one-time `state` from start proves the flow.
  app.get('/callback', async (req, reply) => {
    const token = readSessionToken(req.headers.cookie);
    const session = token ? getSession(db, token) : null;
    const actor: Actor = session ? { kind: 'user', userId: session.user.id } : { kind: 'system' };
    const url = new URL(req.url, 'http://callback.local');
    reply.header('set-cookie', clearReturnCookie(isSecure(req, ctx.config)));
    try {
      const { returnTo } = await s.spotifyAuth.completeAuth({ callbackUrl: url.toString() }, actor);
      return reply.redirect(returnPath(returnTo), 302);
    } catch (e) {
      // Fixed codes only: never put provider text in the URL.
      const code = url.searchParams.has('error')
        ? 'denied'
        : e instanceof SpotifyUnavailableError
          ? 'unavailable'
          : e instanceof SpotifyAccountMismatchError
            ? 'account'
            : 'failed';
      // A recognised state names its destination; an expired or unknown one falls back to the cookie set at start.
      const dest = returnPath(returnToOf(e) ?? readReturnCookie(req.headers.cookie) ?? 'setup');
      return reply.redirect(`${dest}${dest.includes('?') ? '&' : '?'}spotifyError=${code}`, 302);
    }
  });

  app.get('/api/pco/service-types', { preHandler: requireUser }, async () => s.pco().listServiceTypes());

  app.get('/api/pco/service-types/:id/plans', { preHandler: requireUser }, async (req) => {
    const { id } = z.object({ id: pcoId }).parse(req.params);
    const q = plansQuery.parse(req.query);
    const now = s.now();
    const from = q.from ?? new Date(now.getTime() - DAY_MS);
    const to = q.to ?? new Date(now.getTime() + 90 * DAY_MS);
    if (to < from || to.getTime() - from.getTime() > MAX_PLAN_RANGE_MS) {
      throw new ApiError(400, 'invalid_range', 'Choose a range of up to 400 days');
    }
    return s.pco().listPlans(id, { from, to });
  });

  app.get('/api/spotify/playlists', { preHandler: requireUser }, async () => {
    const used = new Map(
      db.select({ id: mappings.id, playlistId: mappings.spotifyPlaylistId }).from(mappings).all().map((m) => [m.playlistId, m.id]),
    );
    const own = await s.spotify.listOwnPlaylists();
    return own.map((p) => ({ ...p, inUseByMappingId: used.get(p.id) ?? null }));
  });
}
