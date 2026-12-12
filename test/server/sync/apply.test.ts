import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import { createSpotifyMock } from '../../mocks/spotify.js';
import { createSpotifyClient } from '../../../src/server/spotify/client.js';
import { applyPlaylist, assertNoExplicit, PlaylistMissingError } from '../../../src/server/sync/apply.js';
import { ExplicitTrackError } from '../../../src/server/matching/resolve.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';

const mock = createSpotifyMock();
const server = setupServer(...mock.handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mock.reset());
afterAll(() => server.close());

const spotify = createSpotifyClient({ getAccessToken: async () => 'tok', sleep: async () => {} });

const t = (id: string, explicit = false): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: id, artists: ['A'], album: 'X', albumArtUrl: null, durationMs: 1, explicit,
});
const playlist = (id: string, uris: string[]) => {
  // The items endpoint only returns tracks it knows; put every referenced track in the catalog.
  for (const u of uris) if (!mock.state.catalog.some((c) => c.uri === u)) mock.state.catalog.push(t(u.split(':')[2]!));
  mock.state.playlists.set(id, { ownerId: mock.state.me.id, name: id, public: false, trackUris: uris, snapshotId: 'snap-0' });
};
const writes = () => mock.state.requests.filter((r) => /^(PUT|POST) .*\/items/.test(r));

describe('assertNoExplicit', () => {
  it('passes clean tracks and lists every explicit id', () => {
    expect(() => assertNoExplicit([t('a'), t('b')])).not.toThrow();
    expect(() => assertNoExplicit([t('a'), t('x', true), t('y', true)])).toThrow(ExplicitTrackError);
    expect(() => assertNoExplicit([t('a'), t('x', true), t('y', true)])).toThrow(/x, y/);
  });
});

describe('applyPlaylist', () => {
  it('does nothing when the playlist already matches in order', async () => {
    playlist('p', ['spotify:track:a', 'spotify:track:b']);
    expect(await applyPlaylist(spotify, 'p', [t('a'), t('b')])).toEqual({ changed: false, added: [], removed: [] });
    expect(writes()).toEqual([]);
  });

  it('replaces when the order differs, reporting no adds or removes', async () => {
    playlist('p', ['spotify:track:b', 'spotify:track:a']);
    expect(await applyPlaylist(spotify, 'p', [t('a'), t('b')])).toEqual({ changed: true, added: [], removed: [] });
    expect(mock.state.playlists.get('p')!.trackUris).toEqual(['spotify:track:a', 'spotify:track:b']);
  });

  it('replaces and reports the multiset diff (repeats count)', async () => {
    playlist('p', ['spotify:track:a', 'spotify:track:old']);
    mock.state.catalog.push(t('b')); // the mock's explicit guard rejects writes of unknown tracks
    const r = await applyPlaylist(spotify, 'p', [t('a'), t('b'), t('a')]);
    expect(r).toEqual({ changed: true, added: ['b', 'a'], removed: ['old'] });
    expect(mock.state.playlists.get('p')!.trackUris).toEqual(['spotify:track:a', 'spotify:track:b', 'spotify:track:a']);
  });

  it('refuses to write an explicit track', async () => {
    playlist('p', []);
    await expect(applyPlaylist(spotify, 'p', [t('a'), t('bad', true)])).rejects.toThrow(ExplicitTrackError);
    expect(writes()).toEqual([]);
    expect(mock.state.playlists.get('p')!.trackUris).toEqual([]);
  });

  it('throws PlaylistMissingError when the playlist is gone', async () => {
    await expect(applyPlaylist(spotify, 'gone', [t('a')])).rejects.toThrow(PlaylistMissingError);
    expect(writes()).toEqual([]);
  });
});
