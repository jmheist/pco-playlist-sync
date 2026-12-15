import { ExplicitTrackError } from '../matching/resolve.js';
import { PLAYLIST_DESCRIPTION, type SpotifyClient } from '../spotify/client.js';
import type { SpotifyTrack } from '../../shared/types.js';

export class PlaylistMissingError extends Error {
  constructor(readonly playlistId: string) {
    super(`Spotify playlist ${playlistId} no longer exists`);
    this.name = 'PlaylistMissingError';
  }
}

/** Last line of defence before any playlist write: no explicit (or unknown) track may reach Spotify. */
export function assertNoExplicit(tracks: SpotifyTrack[]): void {
  const bad = [...new Set(tracks.filter((t) => t.explicit !== false).map((t) => t.id))];
  if (bad.length) throw new ExplicitTrackError(bad);
}

const idOf = (uri: string) => (uri.startsWith('spotify:track:') ? uri.slice('spotify:track:'.length) : uri);

/** Items of `a` not matched by an item of `b`, counting repeats (multiset difference), in `a` order. */
function minus(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
  const out: string[] = [];
  for (const x of a) {
    const n = left.get(x) ?? 0;
    if (n > 0) left.set(x, n - 1);
    else out.push(x);
  }
  return out;
}

/**
 * Makes the playlist exactly `tracks` (order and repeats). No write when it already matches.
 * `added`/`removed` are track ids (multiset diff); a pure reorder is `changed` with both empty.
 */
export async function applyPlaylist(
  spotify: SpotifyClient,
  playlistId: string,
  tracks: SpotifyTrack[],
  // A playlist with a description template gets its text from the runner, so the default line is not filled in first.
  opts: { fillDefaultDescription?: boolean } = {},
): Promise<{ changed: boolean; added: string[]; removed: string[] }> {
  const current = await spotify.getPlaylist(playlistId);
  if (!current) throw new PlaylistMissingError(playlistId);
  // Playlists made before descriptions existed show "null" in Spotify; fill it in once, never over a person's text.
  if (current.description === null && opts.fillDefaultDescription !== false) {
    try {
      await spotify.updatePlaylistDetails(playlistId, { description: PLAYLIST_DESCRIPTION });
    } catch (e) {
      console.warn(`Could not set the description on Spotify playlist ${playlistId}`, e);
    }
  }
  const desired = tracks.map((t) => t.uri);
  const same = desired.length === current.trackUris.length && desired.every((u, i) => u === current.trackUris[i]);
  if (same) return { changed: false, added: [], removed: [] };
  assertNoExplicit(tracks);
  await spotify.replaceItems(playlistId, desired);
  return {
    changed: true,
    added: minus(desired, current.trackUris).map(idOf),
    removed: minus(current.trackUris, desired).map(idOf),
  };
}
