// Live Spotify contract check. Writes ONLY to SPOTIFY_TEST_PLAYLIST_ID, ONLY tracks Spotify marks explicit:false,
// always through the app's applyPlaylist (which runs assertNoExplicit), and always empties the playlist afterwards.
import { describe, expect, it } from 'vitest';
import type { SpotifyTrack } from '../../src/shared/types.js';
import { createSpotifyClient, type SpotifyClient } from '../../src/server/spotify/client.js';
import { applyPlaylist } from '../../src/server/sync/apply.js';
import { ExplicitTrackError } from '../../src/server/matching/resolve.js';

const env = process.env;
const enabled = !!(
  env.SPOTIFY_CLIENT_ID &&
  env.SPOTIFY_REFRESH_TOKEN &&
  env.SPOTIFY_TEST_PLAYLIST_ID
);

async function accessToken(): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: env.SPOTIFY_REFRESH_TOKEN!,
    client_id: env.SPOTIFY_CLIENT_ID!,
  });
  if (env.SPOTIFY_CLIENT_SECRET) {
    headers.authorization = 'Basic ' + Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
  }
  const res = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers, body });
  if (!res.ok) throw new Error(`Spotify token refresh failed (HTTP ${res.status})`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function twoCleanTracks(spotify: SpotifyClient): Promise<SpotifyTrack[]> {
  const found = new Map<string, SpotifyTrack>();
  for (const q of ['Amazing Grace hymn', 'How Great Thou Art', '10,000 Reasons Matt Redman']) {
    for (const t of await spotify.search(q, 10)) if (t.explicit === false && t.uri) found.set(t.uri, t);
    if (found.size >= 2) break;
  }
  return [...found.values()].slice(0, 2);
}

describe.skipIf(!enabled)('Spotify live contract', () => {
  it('search, write two clean tracks, read back, empty', async () => {
    const playlistId = env.SPOTIFY_TEST_PLAYLIST_ID!;
    const token = await accessToken();
    const spotify = createSpotifyClient({ getAccessToken: async () => token });

    const me = await spotify.me();
    expect(me.id).toBeTruthy();

    const results = await spotify.search('Amazing Grace', 5);
    expect(results.length).toBeGreaterThan(0);
    for (const t of results) expect(t.uri).toMatch(/^spotify:track:/);

    const clean = await twoCleanTracks(spotify);
    expect(clean).toHaveLength(2);

    // Refuse to write unless the test playlist is owned by the token's user (listOwnPlaylists only returns those).
    const own = await spotify.listOwnPlaylists();
    if (!own.some((p) => p.id === playlistId)) {
      throw new Error('SPOTIFY_TEST_PLAYLIST_ID is not a playlist owned by the token user; refusing to write');
    }

    try {
      const res = await applyPlaylist(spotify, playlistId, clean);
      expect(res.changed).toBe(true);
      const back = await spotify.getPlaylist(playlistId);
      expect(back?.trackUris).toEqual(clean.map((t) => t.uri));
    } finally {
      // A failing cleanup must not hide the original failure: log it and let the original error propagate.
      await spotify.replaceItems(playlistId, []).catch((e: unknown) => {
        console.error('Cleanup failed; the test playlist may still hold tracks:', e instanceof Error ? e.message : e);
      });
    }
    const emptied = await spotify.getPlaylist(playlistId);
    expect(emptied?.trackUris).toEqual([]);
  });

  it('refuses an explicit track before any write', async () => {
    const token = await accessToken();
    const spotify = createSpotifyClient({ getAccessToken: async () => token });
    const explicit: SpotifyTrack = {
      id: 'x', uri: 'spotify:track:x', name: 'x', artists: [], album: '', albumArtUrl: null, durationMs: 1, explicit: true,
    };
    await expect(applyPlaylist(spotify, env.SPOTIFY_TEST_PLAYLIST_ID!, [explicit])).rejects.toBeInstanceOf(ExplicitTrackError);
  });
});
