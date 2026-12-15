import { createHash, randomBytes } from 'node:crypto';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { mappings } from '../db/schema.js';
import type { SecretStore } from '../secrets/crypto.js';
import type { Settings } from '../settings/settings.js';
import { audit, type Actor } from '../audit/audit.js';

export const SPOTIFY_SCOPES =
  'playlist-read-private playlist-modify-private playlist-modify-public user-read-private';

const PENDING_TTL_MS = 10 * 60 * 1000;
const REFRESH_MARGIN_MS = 60 * 1000;

export class SpotifyAuthBrokenError extends Error {
  constructor(message = 'Spotify sign-in is no longer valid; reconnect Spotify') {
    super(message);
    this.name = 'SpotifyAuthBrokenError';
  }
}

/** Spotify could not be reached or answered with a transient error (5xx/429); stored tokens are still valid. */
export class SpotifyUnavailableError extends Error {
  readonly retryAfterMs?: number;
  constructor(message: string, opts: { retryAfterMs?: number; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'SpotifyUnavailableError';
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

/** Sign-in used a different Spotify account than the one the playlists belong to; nothing was changed. */
export class SpotifyAccountMismatchError extends Error {
  readonly displayName: string;
  constructor(displayName: string) {
    super(
      `This is a different Spotify account (${displayName}). Your playlists belong to the account you signed in with before, so nothing was changed. Sign in with that account.`,
    );
    this.name = 'SpotifyAccountMismatchError';
    this.displayName = displayName;
  }
}

export type SpotifyReturnTo = 'setup' | 'settings';

/** Where a failed sign-in was meant to return to, or null when the state was not recognised (unknown or expired). */
export function returnToOf(e: unknown): SpotifyReturnTo | null {
  const r = (e as { returnTo?: unknown } | null)?.returnTo;
  return r === 'settings' || r === 'setup' ? r : null;
}

/** Redirect URI to register with Spotify and send in the authorize request. */
export function redirectUriFor(cfg: Config, reqIsHttps: boolean, host: string): string {
  const publicHttps = cfg.publicUrl !== null && /^https:\/\//i.test(cfg.publicUrl);
  if (reqIsHttps || publicHttps) {
    const h = publicHttps ? new URL(cfg.publicUrl!).host : host;
    return `https://${h}/callback`;
  }
  return 'http://127.0.0.1:8888/callback';
}

export interface SpotifyAuthDeps {
  db: Db;
  secrets: SecretStore;
  /** Remembers which Spotify account owns the playlists. Optional so callers that never sign in can omit it. */
  settings?: Settings;
  accountsBaseUrl?: string;
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export type CompleteAuthInput = { callbackUrl: string } | { code: string; state: string };

export interface SpotifyAuth {
  startAuth(redirectUri: string, returnTo?: SpotifyReturnTo): { authorizeUrl: string; state: string };
  completeAuth(
    input: CompleteAuthInput,
    actor: Actor,
  ): Promise<{ userId: string; displayName: string; returnTo: SpotifyReturnTo }>;
  getAccessToken(): Promise<string>;
  /** Refreshes now regardless of the stored expiry (e.g. after a 401); shares an in-flight refresh. */
  forceRefresh(): Promise<string>;
}

interface Pending {
  verifier: string;
  redirectUri: string;
  returnTo: SpotifyReturnTo;
  expiresAt: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

const b64url = (b: Buffer) => b.toString('base64url');

export function createSpotifyAuth(deps: SpotifyAuthDeps): SpotifyAuth {
  const { db, secrets, settings } = deps;
  const accountsBase = (deps.accountsBaseUrl ?? 'https://accounts.spotify.com').replace(/\/+$/, '');
  const apiBase = (deps.apiBaseUrl ?? 'https://api.spotify.com').replace(/\/+$/, '');
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = deps.now ?? (() => new Date());
  const pending = new Map<string, Pending>();
  let inflight: Promise<string> | null = null;
  let brokenAudited = false;

  function sweep(t: number): void {
    for (const [k, v] of pending) if (v.expiresAt <= t) pending.delete(k);
  }

  function startAuth(redirectUri: string, returnTo: SpotifyReturnTo = 'setup') {
    const t = now().getTime();
    sweep(t);
    const clientId = secrets.get('spotify.clientId');
    if (!clientId) throw new Error('Spotify client ID is not configured');
    const verifier = b64url(randomBytes(64));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const state = b64url(randomBytes(32));
    pending.set(state, { verifier, redirectUri, returnTo, expiresAt: t + PENDING_TTL_MS });
    const url = new URL(`${accountsBase}/authorize`);
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SPOTIFY_SCOPES,
      state,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    }).toString();
    return { authorizeUrl: url.toString(), state };
  }

  type TokenResult =
    | { kind: 'ok'; tokens: TokenResponse }
    | { kind: 'rejected' } // 400/401: the grant or client is invalid
    | { kind: 'transient'; retryAfterMs?: number; status?: number };

  async function tokenRequest(params: Record<string, string>): Promise<TokenResult> {
    let res: Response;
    try {
      res = await doFetch(`${accountsBase}/api/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
    } catch (cause) {
      throw new SpotifyUnavailableError('Could not reach Spotify', { cause });
    }
    if (res.status === 400 || res.status === 401) return { kind: 'rejected' };
    if (!res.ok) {
      const secs = Number(res.headers.get('retry-after'));
      return {
        kind: 'transient',
        status: res.status,
        ...(res.headers.has('retry-after') && Number.isFinite(secs) ? { retryAfterMs: secs * 1000 } : {}),
      };
    }
    const body = (await res.json().catch(() => null)) as TokenResponse | null;
    return body?.access_token ? { kind: 'ok', tokens: body } : { kind: 'transient', status: res.status };
  }

  function saveTokens(t: TokenResponse): string {
    const access = t.access_token!;
    // Refresh token first: if a later write fails, the long-lived credential is never the one lost.
    if (t.refresh_token) secrets.set('spotify.refreshToken', t.refresh_token);
    secrets.set('spotify.accessToken', access);
    secrets.set(
      'spotify.accessTokenExpiresAt',
      String(now().getTime() + (t.expires_in ?? 3600) * 1000),
    );
    return access;
  }

  async function completeAuth(input: CompleteAuthInput, actor: Actor) {
    let code: string | null;
    let state: string | null;
    let oauthError: string | null = null;
    if ('callbackUrl' in input) {
      let u: URL;
      try {
        u = new URL(input.callbackUrl.trim());
      } catch {
        throw new Error('That does not look like a valid callback URL');
      }
      code = u.searchParams.get('code');
      state = u.searchParams.get('state');
      oauthError = u.searchParams.get('error');
    } else {
      ({ code, state } = input);
    }
    const entry = state ? pending.get(state) : undefined;
    if (state) pending.delete(state); // single use, success or failure
    if (!entry || entry.expiresAt <= now().getTime()) {
      throw new Error('Unknown or expired sign-in state; start the connection again');
    }
    try {
      return await finishAuth(entry, code, oauthError, actor);
    } catch (e) {
      // The state is spent, so tell the caller where this flow was meant to return to.
      if (e instanceof Error) (e as Error & { returnTo?: SpotifyReturnTo }).returnTo = entry.returnTo;
      throw e;
    }
  }

  async function finishAuth(entry: Pending, code: string | null, oauthError: string | null, actor: Actor) {
    if (oauthError) throw new Error(`Spotify declined the sign-in: ${oauthError}`);
    if (!code) throw new Error('The callback URL has no authorization code');
    const clientId = secrets.get('spotify.clientId');
    if (!clientId) throw new Error('Spotify client ID is not configured');

    const result = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: entry.redirectUri,
      client_id: clientId,
      code_verifier: entry.verifier,
    });
    if (result.kind === 'transient') {
      throw new SpotifyUnavailableError('Spotify is unavailable; try again shortly', {
        ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
      });
    }
    if (result.kind !== 'ok' || !result.tokens.refresh_token) throw new Error('Spotify rejected the authorization code');
    const tokens = result.tokens;

    const meRes = await doFetch(`${apiBase}/v1/me`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    if (!meRes.ok) throw new Error(`Could not read the Spotify profile (HTTP ${meRes.status})`);
    const me = (await meRes.json()) as { id: string; display_name?: string | null };
    const displayName = me.display_name || me.id;

    // Playlists belong to one Spotify account. A different one would strand them, so it is refused while any
    // exist; nothing is saved.
    const known = settings?.get('spotifyUserId') ?? null;
    if (known && known !== me.id && db.select({ id: mappings.id }).from(mappings).limit(1).get()) {
      audit(db, {
        actor,
        action: 'connection.spotify_refused',
        targetType: 'spotify',
        after: { attemptedUserId: me.id, attemptedDisplayName: displayName },
      });
      throw new SpotifyAccountMismatchError(displayName);
    }

    saveTokens(tokens);
    if (settings && known !== me.id) settings.set('spotifyUserId', me.id, actor);
    brokenAudited = false;
    audit(db, {
      actor,
      action: 'connection.spotify_connected',
      targetType: 'spotify',
      targetId: me.id,
      after: { userId: me.id, displayName },
    });
    return { userId: me.id, displayName, returnTo: entry.returnTo };
  }

  async function refresh(): Promise<string> {
    const clientId = secrets.get('spotify.clientId');
    const refreshToken = secrets.get('spotify.refreshToken');
    if (!clientId || !refreshToken) throw new SpotifyAuthBrokenError('Spotify is not connected'); // never connected: not "broken"
    const result = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    });
    if (result.kind === 'transient') {
      throw new SpotifyUnavailableError(`Spotify token endpoint unavailable${result.status ? ` (HTTP ${result.status})` : ''}`, {
        ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
      });
    }
    if (result.kind === 'rejected') {
      if (!brokenAudited) {
        brokenAudited = true;
        audit(db, { actor: { kind: 'system' }, action: 'connection.spotify_broken', targetType: 'spotify' });
      }
      throw new SpotifyAuthBrokenError();
    }
    brokenAudited = false;
    return saveTokens(result.tokens);
  }

  async function getAccessToken(): Promise<string> {
    const token = secrets.get('spotify.accessToken');
    const exp = Number(secrets.get('spotify.accessTokenExpiresAt'));
    if (token && Number.isFinite(exp) && exp - now().getTime() >= REFRESH_MARGIN_MS) return token;
    return forceRefresh();
  }

  async function forceRefresh(): Promise<string> {
    if (!inflight) {
      inflight = refresh().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  return { startAuth, completeAuth, getAccessToken, forceRefresh };
}
