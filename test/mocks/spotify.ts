import { http, HttpResponse, type HttpHandler } from 'msw';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import type { SpotifyTrack } from '../../src/shared/types.js';

export const SPOTIFY_ACCOUNTS_BASE = 'https://accounts.spotify.com';
export const SPOTIFY_API_BASE = 'https://api.spotify.com';

export interface SpotifyMockPlaylist {
  ownerId: string;
  name: string;
  public: boolean;
  trackUris: string[];
  snapshotId: string;
  /** Absent behaves like Spotify's null description. */
  description?: string | null;
}

export interface SpotifyMockState {
  me: { id: string; display_name: string; product?: string };
  playlists: Map<string, SpotifyMockPlaylist>;
  catalog: SpotifyTrack[];
  /** When true, refresh_token grants fail with 400 invalid_grant. */
  failRefresh?: boolean;
  /** Number of next API (api.spotify.com) requests to answer with 429. */
  rateLimitNext?: number;
  /** Next token-endpoint request answers with this HTTP status (e.g. 503), then clears. */
  tokenStatusNext?: number;
  /** Next token-endpoint request fails at the network level, then clears. */
  failNetworkNext?: boolean;
  /** When set, API requests whose bearer token differs get 401. */
  validToken?: string;
  /** Seconds an issued access token lives. */
  expiresIn: number;
  /** When true, refresh grants return a new refresh_token. */
  rotateRefreshToken: boolean;
  /** Token endpoint requests seen (parsed form bodies). Secrets included: test-only. */
  tokenRequests: Record<string, string>[];
  /** API requests seen: "METHOD url". */
  requests: string[];
  /** Number of access tokens issued so far (used to make each unique). */
  issued: number;
  /** Playlist writes that carried an explicit or unknown (not in `catalog`) track. Should always be empty. */
  violations: string[];
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/spotify');
const load = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;

export function spotifyFixtureState(): SpotifyMockState {
  return {
    me: load('me.json'),
    playlists: new Map(),
    catalog: [],
    failRefresh: false,
    rateLimitNext: 0,
    tokenStatusNext: undefined,
    failNetworkNext: false,
    validToken: undefined, // listed so reset() clears it
    expiresIn: 3600,
    rotateRefreshToken: false,
    tokenRequests: [],
    requests: [],
    issued: 0,
    violations: [],
  };
}

/** Registry of every mock instance, so test/setup.ts can fail any test that wrote an explicit/unknown track. */
export const spotifyMockRegistry: SpotifyMockState[] = [];

export function createSpotifyMock() {
  const state = spotifyFixtureState();
  spotifyMockRegistry.push(state);

  // `violations` is never replaced (see the PCO mock): the global guard must still see it after reset().
  const keepViolations = <T extends Partial<SpotifyMockState>>(next: T) => ({ ...next, violations: state.violations });
  const reset = () => Object.assign(state, keepViolations(spotifyFixtureState()));
  const seed = (partial: Partial<SpotifyMockState>) => Object.assign(state, keepViolations(partial));

  /** "Never Explicit songs": record any playlist write whose URIs are explicit or not in the catalog. */
  const checkUris = (uris: string[]) => {
    const bad = uris.filter((u) => {
      const t = state.catalog.find((c) => c.uri === u);
      return !t || t.explicit;
    });
    if (bad.length) {
      const shown = bad.slice(0, 5).join(', ') + (bad.length > 5 ? ` (+${bad.length - 5} more)` : '');
      state.violations.push(`Spotify playlist write with explicit or unknown track(s): ${shown}`);
    }
  };

  /** Call in afterEach: fails the test if an explicit or unknown track was written. */
  const assertNoExplicitWrites = () => {
    if (state.violations.length) throw new Error(state.violations.join('; '));
  };

  /** Records an API request; returns a 429 response while `rateLimitNext` > 0. Task 10 handlers call this first. */
  const gate = (request: Request): Response | null => {
    state.requests.push(`${request.method} ${request.url}`);
    if ((state.rateLimitNext ?? 0) > 0) {
      state.rateLimitNext = (state.rateLimitNext ?? 0) - 1;
      return HttpResponse.json({ error: { status: 429, message: 'rate limited' } }, { status: 429, headers: { 'retry-after': '1' } });
    }
    return null;
  };

  /** Bearer check; Task 10 handlers can reuse. */
  const unauthorized = (request: Request): Response | null =>
    request.headers.get('authorization')?.startsWith('Bearer ') &&
    (state.validToken === undefined || request.headers.get('authorization') === `Bearer ${state.validToken}`)
      ? null
      : HttpResponse.json({ error: { status: 401, message: 'No token provided' } }, { status: 401 });

  const handlers: HttpHandler[] = [
    http.post(`${SPOTIFY_ACCOUNTS_BASE}/api/token`, async ({ request }) => {
      const body = Object.fromEntries(new URLSearchParams(await request.text()));
      state.tokenRequests.push(body);
      if (state.failNetworkNext) {
        state.failNetworkNext = false;
        return HttpResponse.error();
      }
      if (state.tokenStatusNext) {
        const status = state.tokenStatusNext;
        state.tokenStatusNext = undefined;
        return HttpResponse.json({ error: 'server_error' }, { status, headers: status === 429 ? { 'retry-after': '2' } : {} });
      }
      const bad = (error: string, status = 400) => HttpResponse.json({ error, error_description: error }, { status });
      if (body.grant_type === 'authorization_code') {
        if (!body.code || !body.code_verifier || !body.redirect_uri || !body.client_id) return bad('invalid_request');
        state.issued += 1;
        return HttpResponse.json({
          access_token: `access-${state.issued}`,
          token_type: 'Bearer',
          expires_in: state.expiresIn,
          refresh_token: `refresh-${state.issued}`,
          scope: 'playlist-read-private playlist-modify-private playlist-modify-public user-read-private',
        });
      }
      if (body.grant_type === 'refresh_token') {
        if (state.failRefresh || !body.refresh_token) return bad('invalid_grant');
        state.issued += 1;
        return HttpResponse.json({
          access_token: `access-${state.issued}`,
          token_type: 'Bearer',
          expires_in: state.expiresIn,
          ...(state.rotateRefreshToken ? { refresh_token: `refresh-${state.issued}` } : {}),
        });
      }
      return bad('unsupported_grant_type');
    }),
    http.get(`${SPOTIFY_API_BASE}/v1/me`, ({ request }) => {
      const limited = gate(request);
      if (limited) return limited;
      const denied = unauthorized(request);
      if (denied) return denied;
      return HttpResponse.json(state.me);
    }),
    ...playlistHandlers(),
  ];

  /** Task 10: current (Feb 2026) playlist/search/track routes. Removed routes answer 404 and are recorded in `state.requests`. */
  function playlistHandlers(): HttpHandler[] {
    const guard = (request: Request) => gate(request) ?? unauthorized(request);
    const err = (status: number, message: string) => HttpResponse.json({ error: { status, message } }, { status });
    const ownerOf = (id: string) => state.playlists.get(id);
    const page = <T,>(all: T[], url: URL, max: number) => {
      const limit = Math.min(Number(url.searchParams.get('limit') ?? max), max);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return { items: all.slice(offset, offset + limit), total: all.length, limit, offset, next: null };
    };
    const byUri = (uri: string) => state.catalog.find((t) => t.uri === uri);
    const rawTrack = (t: SpotifyTrack) => ({
      type: 'track', id: t.id, uri: t.uri, name: t.name, duration_ms: t.durationMs, explicit: t.explicit,
      artists: t.artists.map((name) => ({ name })),
      album: {
        name: t.album,
        images: t.albumArtUrl ? [{ url: `${t.albumArtUrl}?small`, width: 64 }, { url: t.albumArtUrl, width: 640 }] : [],
      },
    });
    const bump = (p: SpotifyMockPlaylist) => { p.snapshotId = `snap-${Number(p.snapshotId.replace('snap-', '')) + 1}`; };
    let created = 0;

    return [
      // Removed in Feb 2026: must never be called.
      http.all(`${SPOTIFY_API_BASE}/v1/playlists/:id/tracks`, ({ request }) => guard(request) ?? err(404, 'removed: use /items')),
      http.all(`${SPOTIFY_API_BASE}/v1/users/:user/playlists`, ({ request }) => guard(request) ?? err(404, 'removed: use /me/playlists')),
      http.get(`${SPOTIFY_API_BASE}/v1/tracks`, ({ request }) => guard(request) ?? err(404, 'removed: get several tracks')),

      http.get(`${SPOTIFY_API_BASE}/v1/me/playlists`, ({ request }) => {
        const early = guard(request);
        if (early) return early;
        const all = [...state.playlists].map(([id, p]) => ({
          id, name: p.name, public: p.public, snapshot_id: p.snapshotId, owner: { id: p.ownerId },
          images: [{ url: `https://img.test/${id}-s.jpg`, width: 64 }, { url: `https://img.test/${id}.jpg`, width: 640 }],
          items: { total: p.trackUris.length },
        }));
        return HttpResponse.json(page(all, new URL(request.url), 50));
      }),
      http.post(`${SPOTIFY_API_BASE}/v1/me/playlists`, async ({ request }) => {
        const early = guard(request);
        if (early) return early;
        const body = (await request.json()) as { name?: string; public?: boolean; description?: string };
        if (!body.name) return err(400, 'name required');
        created += 1;
        const id = `pl-${created}`;
        state.playlists.set(id, { ownerId: state.me.id, name: body.name, public: body.public ?? true, trackUris: [], snapshotId: 'snap-0', description: body.description ?? null });
        return HttpResponse.json({ id, name: body.name, public: body.public ?? true, owner: { id: state.me.id }, snapshot_id: 'snap-0' }, { status: 201 });
      }),
      http.get(`${SPOTIFY_API_BASE}/v1/playlists/:id`, ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const p = ownerOf(String(params.id));
        if (!p) return err(404, 'Not found');
        return HttpResponse.json({ id: params.id, name: p.name, public: p.public, snapshot_id: p.snapshotId, description: p.description ?? null, owner: { id: p.ownerId } });
      }),
      http.put(`${SPOTIFY_API_BASE}/v1/playlists/:id`, async ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const p = ownerOf(String(params.id));
        if (!p) return err(404, 'Not found');
        const body = (await request.json()) as { name?: string; public?: boolean; description?: string };
        if (body.name !== undefined) p.name = body.name;
        if (body.description !== undefined) p.description = body.description;
        if (body.public !== undefined) p.public = body.public;
        return new HttpResponse(null, { status: 200 });
      }),
      http.get(`${SPOTIFY_API_BASE}/v1/playlists/:id/items`, ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const p = ownerOf(String(params.id));
        if (!p) return err(404, 'Not found');
        const entries = p.trackUris.map((uri) => {
          const t = byUri(uri);
          return { added_at: '2026-01-01T00:00:00Z', is_local: false, item: t ? rawTrack(t) : null };
        });
        return HttpResponse.json(page(entries, new URL(request.url), 100));
      }),
      http.put(`${SPOTIFY_API_BASE}/v1/playlists/:id/items`, async ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const p = ownerOf(String(params.id));
        if (!p) return err(404, 'Not found');
        const { uris } = (await request.json()) as { uris?: string[] };
        if (!Array.isArray(uris) || uris.length > 100) return err(400, 'max 100 uris');
        checkUris(uris);
        p.trackUris = [...uris];
        bump(p);
        return HttpResponse.json({ snapshot_id: p.snapshotId });
      }),
      http.post(`${SPOTIFY_API_BASE}/v1/playlists/:id/items`, async ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const p = ownerOf(String(params.id));
        if (!p) return err(404, 'Not found');
        const { uris } = (await request.json()) as { uris?: string[] };
        if (!Array.isArray(uris) || uris.length > 100) return err(400, 'max 100 uris');
        checkUris(uris);
        p.trackUris.push(...uris);
        bump(p);
        return HttpResponse.json({ snapshot_id: p.snapshotId }, { status: 201 });
      }),
      http.get(`${SPOTIFY_API_BASE}/v1/search`, ({ request }) => {
        const early = guard(request);
        if (early) return early;
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get('limit') ?? 5);
        if (limit > 10) return err(400, 'Invalid limit');
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const hits = state.catalog.filter((t) => `${t.name} ${t.artists.join(' ')}`.toLowerCase().includes(q)).slice(0, limit);
        return HttpResponse.json({ tracks: { items: hits.map(rawTrack), total: hits.length, limit } });
      }),
      http.get(`${SPOTIFY_API_BASE}/v1/tracks/:id`, ({ request, params }) => {
        const early = guard(request);
        if (early) return early;
        const t = state.catalog.find((c) => c.id === params.id);
        return t ? HttpResponse.json(rawTrack(t)) : err(404, 'Not found');
      }),
    ];
  }

  return { state, handlers, reset, seed, gate, unauthorized, assertNoExplicitWrites };
}
