import type { SpotifyTrack } from '../../shared/types.js';
import { SpotifyUnavailableError } from './auth.js';

/**
 * Since Spotify's Feb 2026 developer-mode changes the app OWNER's account must have Spotify Premium.
 * Setup UI shows a warning based on this flag. (Sources: developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)
 */
export const PREMIUM_REQUIRED = true;

/** Spotify's apps render a missing description as "null", so every playlist we manage gets this one. */
export const PLAYLIST_DESCRIPTION = 'Updated automatically from Planning Center by PCO Playlist Sync.';

/** Confirmed current (non-removed) endpoints, relative to the API base. */
const PATHS = {
  me: '/v1/me',
  ownPlaylists: '/v1/me/playlists', // GET list, POST create (replaces POST /users/{id}/playlists)
  playlist: (id: string) => `/v1/playlists/${encodeURIComponent(id)}`, // GET, PUT (details)
  playlistItems: (id: string) => `/v1/playlists/${encodeURIComponent(id)}/items`, // GET, POST, PUT (replaces /tracks)
  search: '/v1/search',
  track: (id: string) => `/v1/tracks/${encodeURIComponent(id)}`, // GET /v1/tracks (several) was REMOVED in Feb 2026
} as const;

const SEARCH_DEFAULT_LIMIT = 5;
const SEARCH_MAX_LIMIT = 10; // dev-mode cap since Feb 2026
const ITEMS_PAGE = 100;
const PLAYLISTS_PAGE = 50;
const WRITE_CHUNK = 100;
const TRACK_CONCURRENCY = 5;
const MAX_429_RETRIES = 3;
const DEFAULT_RETRY_MS = 1000;
/** A Retry-After up to this long is waited out; a longer one fails the call at once (see `blockedUntil`). */
const MAX_RETRY_MS = 10_000;

export class SpotifyApiError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message ?? `Spotify API error (HTTP ${status})`);
    this.name = 'SpotifyApiError';
    this.status = status;
  }
}

export interface OwnPlaylist {
  id: string;
  name: string;
  public: boolean;
  trackCount: number;
  imageUrl: string | null;
}

export interface SpotifyClient {
  me(): Promise<{ id: string; displayName: string; product: string | null }>;
  listOwnPlaylists(): Promise<OwnPlaylist[]>;
  getPlaylist(
    id: string,
  ): Promise<{ id: string; name: string; snapshotId: string; description: string | null; trackUris: string[] } | null>;
  createPlaylist(name: string, isPublic: boolean, description?: string): Promise<{ id: string }>;
  updatePlaylistDetails(id: string, details: { name?: string; public?: boolean; description?: string }): Promise<void>;
  replaceItems(playlistId: string, uris: string[]): Promise<void>;
  search(query: string, limit: number): Promise<SpotifyTrack[]>;
  getTracks(ids: string[]): Promise<SpotifyTrack[]>;
  /** Requests sent to Spotify so far (each fetch, retries included). */
  stats(): { requests: number };
}

export interface SpotifyClientDeps {
  getAccessToken: () => Promise<string>;
  forceRefresh?: () => Promise<string>;
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  /** Test seam for 429 waits. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the clock. */
  now?: () => number;
  /** Called when Spotify asks for a wait too long to sit out; the argument is the wait in ms. */
  onRateLimit?: (retryAfterMs: number) => void;
}

interface RawImage { url?: string; width?: number | null }
interface RawTrack {
  id?: string; uri?: string; name?: string; type?: string; duration_ms?: number; explicit?: boolean;
  artists?: { name?: string }[]; album?: { name?: string; images?: RawImage[] };
}
interface RawPlaylist {
  id: string; name: string; public?: boolean | null; snapshot_id?: string;
  owner?: { id?: string }; images?: RawImage[] | null;
  items?: { total?: number }; tracks?: { total?: number };
}
interface Paging<T> { items?: T[]; total?: number }

function largestImage(images: RawImage[] | null | undefined): string | null {
  if (!images?.length) return null;
  const best = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
  return best?.url ?? null;
}

function mapTrack(t: RawTrack): SpotifyTrack {
  return {
    id: t.id ?? '',
    uri: t.uri ?? '',
    name: t.name ?? '',
    artists: (t.artists ?? []).map((a) => a.name ?? '').filter(Boolean),
    album: t.album?.name ?? '',
    albumArtUrl: largestImage(t.album?.images),
    durationMs: t.duration_ms ?? 0,
    explicit: t.explicit !== false, // fail closed: a missing flag counts as explicit
  };
}

export function createSpotifyClient(deps: SpotifyClientDeps): SpotifyClient {
  const base = (deps.apiBaseUrl ?? 'https://api.spotify.com').replace(/\/+$/, '');
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const now = deps.now ?? (() => Date.now());
  // When Spotify rate limits us, no request goes out until this time: every call fails at once instead of
  // waiting (and adding to the limit). Syncs then end quickly, and a person's click gets an answer.
  let blockedUntil = 0;
  let requests = 0;

  function retryDelay(res: Response): number {
    const raw = res.headers.get('retry-after');
    const secs = raw === null || raw.trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(secs) || secs < 0) return DEFAULT_RETRY_MS;
    return secs * 1000;
  }

  function block(wait: number): SpotifyUnavailableError {
    blockedUntil = Math.max(blockedUntil, now() + wait);
    deps.onRateLimit?.(wait);
    return new SpotifyUnavailableError('Spotify is rate limiting requests', { retryAfterMs: wait });
  }

  /** Returns the response for 2xx and 404; throws for everything else. */
  async function call(
    method: string,
    path: string,
    opts: { query?: Record<string, string | number>; body?: unknown } = {},
  ): Promise<{ status: number; json: unknown }> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v));
    let token = await deps.getAccessToken();
    let refreshed = false;
    let retries429 = 0;
    for (;;) {
      const left = blockedUntil - now();
      if (left > 0) throw new SpotifyUnavailableError('Spotify is rate limiting requests', { retryAfterMs: left });
      let res: Response;
      try {
        requests += 1;
        res = await doFetch(url.toString(), {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });
      } catch (cause) {
        throw new SpotifyUnavailableError('Could not reach Spotify', { cause });
      }
      if (res.status === 401 && !refreshed && deps.forceRefresh) {
        refreshed = true;
        token = await deps.forceRefresh();
        continue;
      }
      if (res.status === 429) {
        const wait = retryDelay(res);
        if (wait > MAX_RETRY_MS || retries429 >= MAX_429_RETRIES) throw block(wait);
        retries429 += 1;
        await sleep(wait);
        continue;
      }
      if (res.status >= 500) throw new SpotifyUnavailableError(`Spotify is unavailable (HTTP ${res.status})`);
      if (res.status === 404) return { status: 404, json: null };
      if (!res.ok) throw new SpotifyApiError(res.status);
      const json: unknown = await res.json().catch(() => null);
      return { status: res.status, json };
    }
  }

  /** 404 on a resource we expect to exist is an error; only getPlaylist/getTracks treat it as absence. */
  async function callOk(method: string, path: string, opts?: Parameters<typeof call>[2]): Promise<unknown> {
    const r = await call(method, path, opts);
    if (r.status === 404) throw new SpotifyApiError(404);
    return r.json;
  }

  async function me() {
    const j = (await callOk('GET', PATHS.me)) as { id: string; display_name?: string | null; product?: string | null };
    // `product` was removed from the user object in Feb 2026; tolerate absence.
    return { id: j.id, displayName: j.display_name || j.id, product: j.product ?? null };
  }

  async function listOwnPlaylists(): Promise<OwnPlaylist[]> {
    const { id: meId } = await me();
    const out: OwnPlaylist[] = [];
    for (let offset = 0; ; ) {
      const page = (await callOk('GET', PATHS.ownPlaylists, {
        query: { limit: PLAYLISTS_PAGE, offset },
      })) as Paging<RawPlaylist | null>;
      const items = page.items ?? [];
      for (const p of items) {
        if (!p || p.owner?.id !== meId) continue;
        out.push({
          id: p.id,
          name: p.name,
          public: p.public === true,
          trackCount: p.items?.total ?? p.tracks?.total ?? 0,
          imageUrl: largestImage(p.images),
        });
      }
      offset += items.length;
      if (items.length === 0 || offset >= (page.total ?? 0)) break;
    }
    return out;
  }

  async function getPlaylist(id: string) {
    const head = await call('GET', PATHS.playlist(id), { query: { fields: 'id,name,snapshot_id,description' } });
    if (head.status === 404) return null;
    const h = head.json as { name: string; snapshot_id?: string; description?: string | null };
    const description = h.description?.trim() && h.description.trim() !== 'null' ? h.description : null;
    const trackUris: string[] = [];
    for (let offset = 0; ; ) {
      const r = await call('GET', PATHS.playlistItems(id), { query: { limit: ITEMS_PAGE, offset } });
      if (r.status === 404) return null;
      const page = r.json as Paging<{ item?: RawTrack | null; track?: RawTrack | null; is_local?: boolean }>;
      const items = page.items ?? [];
      for (const entry of items) {
        const t = entry.item ?? entry.track; // `track` is the deprecated alias of `item`
        if (!t || entry.is_local || t.type !== 'track' || !t.uri) continue;
        trackUris.push(t.uri);
      }
      offset += items.length;
      if (items.length === 0 || offset >= (page.total ?? 0)) break;
    }
    return { id, name: h.name, snapshotId: h.snapshot_id ?? '', description, trackUris };
  }

  async function createPlaylist(name: string, isPublic: boolean, description?: string) {
    const j = (await callOk('POST', PATHS.ownPlaylists, { body: { name, public: isPublic, description: description ?? PLAYLIST_DESCRIPTION } })) as { id: string };
    return { id: j.id };
  }

  async function updatePlaylistDetails(id: string, details: { name?: string; public?: boolean; description?: string }) {
    const body: { name?: string; public?: boolean; description?: string } = {};
    if (details.name !== undefined) body.name = details.name;
    if (details.public !== undefined) body.public = details.public;
    if (details.description !== undefined) body.description = details.description;
    await callOk('PUT', PATHS.playlist(id), { body });
  }

  /**
   * Not atomic: the first PUT resets the playlist, then the rest is appended in chunks. If a later chunk
   * fails the playlist is left partial, but retrying the whole call is safe (the PUT starts over).
   */
  async function replaceItems(playlistId: string, uris: string[]) {
    await callOk('PUT', PATHS.playlistItems(playlistId), { body: { uris: uris.slice(0, WRITE_CHUNK) } });
    for (let i = WRITE_CHUNK; i < uris.length; i += WRITE_CHUNK) {
      await callOk('POST', PATHS.playlistItems(playlistId), { body: { uris: uris.slice(i, i + WRITE_CHUNK) } });
    }
  }

  async function search(query: string, limit: number) {
    const lim = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT));
    const j = (await callOk('GET', PATHS.search, { query: { q: query, type: 'track', limit: lim } })) as {
      tracks?: { items?: (RawTrack | null)[] };
    };
    return (j.tracks?.items ?? []).filter((t): t is RawTrack => !!t).map(mapTrack);
  }

  /** The several-tracks endpoint is gone; fetch singly with bounded concurrency. Unknown ids are omitted. */
  async function getTracks(ids: string[]) {
    const results: (SpotifyTrack | null)[] = new Array<SpotifyTrack | null>(ids.length).fill(null);
    let next = 0;
    let failed = false;
    async function worker() {
      while (!failed && next < ids.length) {
        const i = next++;
        let r: Awaited<ReturnType<typeof call>>;
        try {
          r = await call('GET', PATHS.track(ids[i]!));
        } catch (e) {
          failed = true;
          throw e;
        }
        if (r.status !== 404 && r.json) results[i] = mapTrack(r.json as RawTrack);
      }
    }
    await Promise.all(Array.from({ length: Math.min(TRACK_CONCURRENCY, ids.length) }, worker));
    return results.filter((t): t is SpotifyTrack => t !== null);
  }

  const stats = () => ({ requests });

  return { me, listOwnPlaylists, getPlaylist, createPlaylist, updatePlaylistDetails, replaceItems, search, getTracks, stats };
}
