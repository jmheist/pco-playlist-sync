// Mirrors ReportV1 in the app's src/shared/report.ts. No runtime dependencies: the app's contract test imports this file.
// The key lists are copied (this is a separate package); test/server/reporting/workerContract.test.ts asserts they match.

export const ERROR_KINDS = [
  'pco_auth', 'pco_rate_limit', 'pco_unavailable', 'pco_version',
  'spotify_auth', 'spotify_rate_limit', 'spotify_unavailable', 'spotify_account_mismatch',
  'playlist_missing', 'network', 'other',
] as const;

export const ATTENTION_KEYS = [
  'ok', 'frozen', 'choose_plan', 'no_upcoming', 'waiting_for_songs', 'playlist_missing', 'connection_broken', 'sync_error',
] as const;

export const REVIEW_KEYS = [
  'low_confidence', 'close_call', 'no_match', 'explicit', 'pco_link_changed', 'other_arrangement',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

export interface ReportV1 {
  schema: 1;
  installId: string;
  appVersion: string;
  updateChannel: 'stable' | 'beta';
  runtime: 'docker' | 'node';
  arch: string;
  installAgeDays: number;
  users: number;
  companionKeys: number;
  playlists: { setlist: number; songbook: number; plan: number; disabled: number };
  attention: Record<(typeof ATTENTION_KEYS)[number], number>;
  reviewQueue: Record<(typeof REVIEW_KEYS)[number], number>;
  syncs: {
    runs: number; ok: number; partial: number; error: number; manual: number; api: number;
    playlistsUpdated: number; playlistsUnchanged: number; playlistsFailed: number;
  };
  songs: { auto: number; pcoLink: number; manual: number; unmatched: number };
  errors: Partial<Record<ErrorKind, number>>;
  settings: { syncIntervalMinutes: number; skipWords: number; customThemes: number; themeIsDefault: boolean };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^[0-9A-Za-z.+-]+$/;
const ARCH = /^[0-9A-Za-z_-]{1,20}$/;
const MAX_COUNT = 1_000_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT;

/** An object with exactly `keys` (or, when `partial`, a subset of them), every value a count. */
function countsObject(v: unknown, keys: readonly string[], partial = false): boolean {
  if (!isObj(v)) return false;
  const present = Object.keys(v);
  if (present.some((k) => !keys.includes(k))) return false;
  if (!partial && present.length !== keys.length) return false;
  return present.every((k) => isCount(v[k]));
}

/** Returns the body typed as ReportV1 if it matches exactly (unknown keys rejected), else null. */
export function validateReport(body: unknown): ReportV1 | null {
  if (!isObj(body)) return null;
  const top = ['schema', 'installId', 'appVersion', 'updateChannel', 'runtime', 'arch', 'installAgeDays', 'users',
    'companionKeys', 'playlists', 'attention', 'reviewQueue', 'syncs', 'songs', 'errors', 'settings'];
  const keys = Object.keys(body);
  if (keys.length !== top.length || keys.some((k) => !top.includes(k))) return null;

  if (body.schema !== 1) return null;
  if (typeof body.installId !== 'string' || !UUID.test(body.installId)) return null;
  if (typeof body.appVersion !== 'string' || body.appVersion.length < 1 || body.appVersion.length > 40 || !VERSION.test(body.appVersion)) return null;
  if (body.updateChannel !== 'stable' && body.updateChannel !== 'beta') return null;
  if (body.runtime !== 'docker' && body.runtime !== 'node') return null;
  if (typeof body.arch !== 'string' || !ARCH.test(body.arch)) return null;
  if (!isCount(body.installAgeDays) || !isCount(body.users) || !isCount(body.companionKeys)) return null;

  if (!countsObject(body.playlists, ['setlist', 'songbook', 'plan', 'disabled'])) return null;
  if (!countsObject(body.attention, ATTENTION_KEYS)) return null;
  if (!countsObject(body.reviewQueue, REVIEW_KEYS)) return null;
  if (!countsObject(body.syncs, ['runs', 'ok', 'partial', 'error', 'manual', 'api', 'playlistsUpdated', 'playlistsUnchanged', 'playlistsFailed'])) return null;
  if (!countsObject(body.songs, ['auto', 'pcoLink', 'manual', 'unmatched'])) return null;
  if (!countsObject(body.errors, ERROR_KINDS, true)) return null;

  const s = body.settings;
  if (!isObj(s) || Object.keys(s).length !== 4) return null;
  if (!isCount(s.syncIntervalMinutes) || !isCount(s.skipWords) || !isCount(s.customThemes) || typeof s.themeIsDefault !== 'boolean') return null;

  return body as unknown as ReportV1;
}
