import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { setupServer } from 'msw/node';
import { createSpotifyMock } from '../../mocks/spotify.js';
import { createSpotifyClient, PLAYLIST_DESCRIPTION, PREMIUM_REQUIRED, SpotifyApiError } from '../../../src/server/spotify/client.js';
import { SpotifyUnavailableError } from '../../../src/server/spotify/auth.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';

const mock = createSpotifyMock();
const server = setupServer(...mock.handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mock.reset());
afterAll(() => server.close());

const track = (n: number, extra: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
  id: `t${n}`, uri: `spotify:track:t${n}`, name: `Song ${n}`, artists: [`Artist ${n}`, 'Guest'], album: `Album ${n}`,
  albumArtUrl: `https://img.test/a${n}.jpg`, durationMs: 200000 + n, explicit: false, ...extra,
});
const sleep = vi.fn(async () => {});
const mk = (over: Partial<Parameters<typeof createSpotifyClient>[0]> = {}) =>
  createSpotifyClient({ getAccessToken: async () => 'tok', sleep, ...over });
const calls = () => mock.state.requests;
const putPlaylist = (id: string, name: string, ownerId = mock.state.me.id, trackUris: string[] = []) =>
  mock.state.playlists.set(id, { ownerId, name, public: false, trackUris, snapshotId: 'snap-0' });

describe('client', () => {
  it('exports PREMIUM_REQUIRED', () => expect(PREMIUM_REQUIRED).toBe(true));

  it('me() maps the profile and tolerates a missing product', async () => {
    expect(await mk().me()).toEqual({ id: 'spotify_user_1', displayName: 'Example Worship', product: 'premium' });
    mock.state.me = { id: 'u', display_name: '' };
    expect(await mk().me()).toEqual({ id: 'u', displayName: 'u', product: null });
  });

  it('listOwnPlaylists excludes followed playlists, pages, and uses items total and largest image', async () => {
    putPlaylist('mine', 'Mine', undefined, ['spotify:track:t1', 'spotify:track:t2']);
    putPlaylist('followed', 'Someone else', 'other_user');
    for (let i = 0; i < 60; i++) putPlaylist(`bulk${i}`, `Bulk ${i}`);
    const list = await mk().listOwnPlaylists();
    expect(list).toHaveLength(61);
    expect(list.find((p) => p.id === 'followed')).toBeUndefined();
    expect(list.find((p) => p.id === 'mine')).toEqual({ id: 'mine', name: 'Mine', public: false, trackCount: 2, imageUrl: 'https://img.test/mine.jpg' });
    expect(calls().filter((c) => c.includes('/v1/me/playlists'))).toHaveLength(2);
  });

  it('createPlaylist and updatePlaylistDetails use /me/playlists and PUT /playlists/{id}', async () => {
    const c = mk();
    const { id } = await c.createPlaylist('New', false);
    expect(mock.state.playlists.get(id)).toMatchObject({ name: 'New', public: false, ownerId: 'spotify_user_1' });
    await c.updatePlaylistDetails(id, { name: 'Renamed', public: true });
    expect(mock.state.playlists.get(id)).toMatchObject({ name: 'Renamed', public: true });
    await c.updatePlaylistDetails(id, { name: 'Only name' });
    expect(mock.state.playlists.get(id)).toMatchObject({ name: 'Only name', public: true });
  });

  it('createPlaylist sends the standard description', async () => {
    const { id } = await mk().createPlaylist('New', false);
    expect(PLAYLIST_DESCRIPTION).toBe('Updated automatically from Planning Center by PCO Playlist Sync.');
    expect(mock.state.playlists.get(id)!.description).toBe(PLAYLIST_DESCRIPTION);
  });

  it('updatePlaylistDetails sends a description', async () => {
    putPlaylist('p', 'P');
    await mk().updatePlaylistDetails('p', { description: 'Hello' });
    expect(mock.state.playlists.get('p')).toMatchObject({ name: 'P', description: 'Hello' });
  });

  it('getPlaylist asks for the description and maps missing/null/blank/"null" to null', async () => {
    putPlaylist('p', 'P');
    for (const d of [undefined, null, '', '   ', 'null']) {
      mock.state.playlists.get('p')!.description = d;
      expect((await mk().getPlaylist('p'))!.description).toBeNull();
    }
    expect(calls().some((c) => c.includes('fields=id%2Cname%2Csnapshot_id%2Cdescription'))).toBe(true);
    mock.state.playlists.get('p')!.description = 'Written by a person';
    expect((await mk().getPlaylist('p'))!.description).toBe('Written by a person');
  });

  it('getPlaylist pages all items, skips null/local/episode items, returns snapshot', async () => {
    mock.state.catalog = Array.from({ length: 150 }, (_, i) => track(i));
    putPlaylist('p', 'P', undefined, [...mock.state.catalog.map((t) => t.uri), 'spotify:track:gone']);
    const got = await mk().getPlaylist('p');
    expect(got).toMatchObject({ id: 'p', name: 'P', snapshotId: 'snap-0' });
    expect(got!.trackUris).toHaveLength(150); // 'gone' maps to a null item and is skipped
    expect(got!.trackUris[149]).toBe('spotify:track:t149');
    expect(calls().filter((c) => c.includes('/playlists/p/items'))).toHaveLength(2);
  });

  it('getPlaylist ignores local and episode entries', async () => {
    const fetchStub = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      const body = u.includes('/items')
        ? { total: 3, items: [
            { is_local: true, item: { type: 'track', uri: 'spotify:local:x' } },
            { is_local: false, item: { type: 'episode', uri: 'spotify:episode:e' } },
            { is_local: false, track: { type: 'track', uri: 'spotify:track:ok' } },
          ] }
        : { name: 'N', snapshot_id: 's' };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const got = await mk({ fetch: fetchStub as unknown as typeof fetch }).getPlaylist('x');
    expect(got!.trackUris).toEqual(['spotify:track:ok']);
  });

  it('getPlaylist of a deleted id is null', async () => {
    expect(await mk().getPlaylist('nope')).toBeNull();
  });

  it('replaceItems with 250 URIs is 1 replace + 2 appends and preserves order', async () => {
    putPlaylist('p', 'P', undefined, ['spotify:track:old']);
    const uris = Array.from({ length: 250 }, (_, i) => `spotify:track:t${i}`);
    mock.state.catalog = Array.from({ length: 250 }, (_, i) => track(i)); // the mock's explicit guard rejects unknown tracks
    await mk().replaceItems('p', uris);
    expect(mock.state.playlists.get('p')!.trackUris).toEqual(uris);
    const writes = calls().filter((c) => /^(PUT|POST) .*\/playlists\/p\/items/.test(c));
    expect(writes.map((w) => w.split(' ')[0])).toEqual(['PUT', 'POST', 'POST']);
  });

  it('replaceItems([]) empties the playlist', async () => {
    putPlaylist('p', 'P', undefined, ['spotify:track:a', 'spotify:track:b']);
    await mk().replaceItems('p', []);
    expect(mock.state.playlists.get('p')!.trackUris).toEqual([]);
  });

  it('never calls the removed /tracks playlist routes or GET /tracks', async () => {
    putPlaylist('p', 'P');
    mock.state.catalog = [track(1)];
    const c = mk();
    await c.getPlaylist('p');
    await c.replaceItems('p', ['spotify:track:t1']);
    await c.getTracks(['t1']);
    await c.createPlaylist('x', true);
    expect(calls().some((r) => /\/playlists\/[^/]+\/tracks|\/v1\/tracks(\?|$)|\/users\//.test(r))).toBe(false);
  });

  it('search maps explicit, album art (largest), and artists, and caps limit at 10', async () => {
    mock.state.catalog = [track(1, { explicit: true }), track(2, { albumArtUrl: null })];
    const res = await mk().search('song', 50);
    expect(res).toEqual([track(1, { explicit: true }), track(2, { albumArtUrl: null })]);
    expect(calls().at(-1)).toContain('limit=10');
  });

  it('getTracks returns tracks in input order, skipping unknown ids', async () => {
    mock.state.catalog = Array.from({ length: 120 }, (_, i) => track(i));
    const ids = ['t5', 'missing', ...Array.from({ length: 100 }, (_, i) => `t${i + 10}`), 't0'];
    const res = await mk().getTracks(ids);
    expect(res).toHaveLength(102);
    expect(res[0]!.id).toBe('t5');
    expect(res.at(-1)!.id).toBe('t0');
    expect(await mk().getTracks([])).toEqual([]);
  });

  it('fails closed: a track without an explicit flag maps to explicit: true', async () => {
    const fetchStub = (async () =>
      new Response(JSON.stringify({ tracks: { items: [{ id: 'a', uri: 'spotify:track:a', name: 'A' }] } }), { status: 200 })) as unknown as typeof fetch;
    const res = await mk({ fetch: fetchStub }).search('a', 5);
    expect(res[0]!.explicit).toBe(true);
  });

  it('search defaults a non-finite limit to 5', async () => {
    await mk().search('x', NaN);
    expect(calls().at(-1)).toContain('limit=5');
  });

  it('replaceItems is retry-safe after a partial failure', async () => {
    putPlaylist('p', 'P');
    const uris = Array.from({ length: 250 }, (_, i) => `spotify:track:t${i}`);
    mock.state.catalog = Array.from({ length: 250 }, (_, i) => track(i)); // the mock's explicit guard rejects unknown tracks
    let posts = 0;
    const flaky = (async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && ++posts === 2) return new Response('{}', { status: 400 });
      return fetch(url, init);
    }) as unknown as typeof fetch;
    await expect(mk({ fetch: flaky }).replaceItems('p', uris)).rejects.toMatchObject({ status: 400 });
    expect(mock.state.playlists.get('p')!.trackUris).toHaveLength(200);
    await mk({ fetch: flaky }).replaceItems('p', uris);
    expect(mock.state.playlists.get('p')!.trackUris).toEqual(uris);
  });

  it('getTracks stops issuing requests after a failure', async () => {
    let n = 0;
    const failing = (async () => (++n >= 2 ? new Response('{}', { status: 503 }) : new Response('{}', { status: 404 }))) as unknown as typeof fetch;
    const ids = Array.from({ length: 50 }, (_, i) => `t${i}`);
    await expect(mk({ fetch: failing }).getTracks(ids)).rejects.toBeInstanceOf(SpotifyUnavailableError);
    expect(n).toBeLessThanOrEqual(6);
  });

  describe('errors and retries', () => {
    it('retries a 429 honouring Retry-After', async () => {
      mock.state.rateLimitNext = 2;
      sleep.mockClear();
      expect((await mk().me()).id).toBe('spotify_user_1');
      expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 1000]);
    });

    it('stats() counts every request sent, retries included', async () => {
      const c = mk();
      expect(c.stats()).toEqual({ requests: 0 });
      await c.me();
      expect(c.stats().requests).toBe(1);
      mock.state.rateLimitNext = 2;
      await c.me();
      expect(c.stats().requests).toBe(4); // two 429s and the answer
    });

    it('gives up after 3 retries with SpotifyUnavailableError', async () => {
      mock.state.rateLimitNext = 10;
      sleep.mockClear();
      await expect(mk().me()).rejects.toBeInstanceOf(SpotifyUnavailableError);
      expect(sleep).toHaveBeenCalledTimes(3);
    });

    it('defaults to 1 s for a missing/invalid Retry-After and waits a short Retry-After', async () => {
      const answers = [
        new Response('{}', { status: 429 }),
        new Response('{}', { status: 429, headers: { 'retry-after': 'soon' } }),
        new Response('{}', { status: 429, headers: { 'retry-after': '8' } }),
        new Response(JSON.stringify({ id: 'u' }), { status: 200 }),
      ];
      sleep.mockClear();
      await mk({ fetch: (async () => answers.shift()!) as unknown as typeof fetch }).me();
      expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 1000, 8000]);
    });

    it('a long Retry-After fails straight away, and every call until then fails without asking Spotify', async () => {
      let t = 1_000_000;
      let calls = 0;
      const onRateLimit = vi.fn();
      const f = (async () => {
        calls += 1;
        return calls === 1
          ? new Response('{}', { status: 429, headers: { 'retry-after': '3600' } })
          : new Response(JSON.stringify({ id: 'u' }), { status: 200 });
      }) as unknown as typeof fetch;
      sleep.mockClear();
      const c = mk({ fetch: f, now: () => t, onRateLimit });
      const err = await c.me().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SpotifyUnavailableError);
      expect((err as SpotifyUnavailableError).retryAfterMs).toBe(3_600_000);
      expect(sleep).not.toHaveBeenCalled();
      expect(onRateLimit).toHaveBeenCalledWith(3_600_000);

      t += 60_000; // still inside the wait: no request goes out
      const again = await c.me().catch((e: unknown) => e);
      expect(again).toBeInstanceOf(SpotifyUnavailableError);
      expect((again as SpotifyUnavailableError).retryAfterMs).toBe(3_540_000);
      expect(calls).toBe(1);

      t += 3_540_000; // the wait is over: requests go out again
      expect((await c.me()).id).toBe('u');
      expect(calls).toBe(2);
    });

    it('after giving up on repeated 429s, holds off for the last Retry-After', async () => {
      let calls = 0;
      const f = (async () => {
        calls += 1;
        return new Response('{}', { status: 429, headers: { 'retry-after': '5' } });
      }) as unknown as typeof fetch;
      const c = mk({ fetch: f, now: () => 0 });
      await expect(c.me()).rejects.toBeInstanceOf(SpotifyUnavailableError);
      expect(calls).toBe(4);
      await expect(c.me()).rejects.toBeInstanceOf(SpotifyUnavailableError);
      expect(calls).toBe(4);
    });

    it('maps 5xx and network errors to SpotifyUnavailableError', async () => {
      const five = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
      await expect(mk({ fetch: five }).me()).rejects.toBeInstanceOf(SpotifyUnavailableError);
      const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
      await expect(mk({ fetch: down }).me()).rejects.toBeInstanceOf(SpotifyUnavailableError);
    });

    it('maps other 4xx to SpotifyApiError with status', async () => {
      const err = await mk().updatePlaylistDetails('nope', { name: 'x' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SpotifyApiError);
      expect((err as SpotifyApiError).status).toBe(404);
      const forbidden = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch;
      await expect(mk({ fetch: forbidden }).me()).rejects.toMatchObject({ status: 403 });
    });

    it('on 401 force-refreshes once and retries', async () => {
      mock.state.validToken = 'fresh';
      const forceRefresh = vi.fn(async () => 'fresh');
      const c = mk({ getAccessToken: async () => 'stale', forceRefresh });
      expect((await c.me()).id).toBe('spotify_user_1');
      expect(forceRefresh).toHaveBeenCalledTimes(1);
    });

    it('does not loop when the refreshed token is still rejected', async () => {
      mock.state.validToken = 'never';
      const forceRefresh = vi.fn(async () => 'still-bad');
      await expect(mk({ getAccessToken: async () => 'stale', forceRefresh }).me()).rejects.toMatchObject({ status: 401 });
      expect(forceRefresh).toHaveBeenCalledTimes(1);
    });
  });
});
