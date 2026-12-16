import type { ReportV1 } from '../src/validate.js';

export const ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

export function report(over: Partial<ReportV1> = {}): ReportV1 {
  return {
    schema: 1, installId: ID, appVersion: '0.0.0-beta.26', updateChannel: 'beta', runtime: 'docker', arch: 'arm64',
    installAgeDays: 12, users: 3, companionKeys: 1,
    playlists: { setlist: 2, songbook: 1, plan: 1, disabled: 0 },
    attention: { ok: 3, frozen: 0, choose_plan: 0, no_upcoming: 0, waiting_for_songs: 1, playlist_missing: 0, connection_broken: 0, sync_error: 0 },
    reviewQueue: { low_confidence: 0, close_call: 1, no_match: 2, explicit: 0, pco_link_changed: 0, other_arrangement: 0 },
    syncs: { runs: 24, ok: 23, partial: 1, error: 0, manual: 2, api: 0, playlistsUpdated: 3, playlistsUnchanged: 90, playlistsFailed: 1 },
    songs: { auto: 10, pcoLink: 4, manual: 1, unmatched: 2 },
    errors: { spotify_rate_limit: 1 },
    settings: { syncIntervalMinutes: 60, skipWords: 2, customThemes: 0, themeIsDefault: true },
    ...over,
  };
}
