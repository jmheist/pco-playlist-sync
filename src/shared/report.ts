import type { AttentionReason, ReviewReason } from './types.js';


/** Why a sync item failed, as a coarse category with no free text. Safe to include in anonymous usage reports. */
export const ERROR_KINDS = [
  'pco_auth',
  'pco_rate_limit',
  'pco_unavailable',
  'pco_version',
  'spotify_auth',
  'spotify_rate_limit',
  'spotify_unavailable',
  'spotify_account_mismatch',
  'playlist_missing',
  'network',
  'other',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

export const ATTENTION_KEYS = [
  'ok',
  'frozen',
  'choose_plan',
  'no_upcoming',
  'waiting_for_songs',
  'playlist_missing',
  'connection_broken',
  'sync_error',
] as const satisfies readonly ('ok' | 'frozen' | AttentionReason)[];

export const REVIEW_KEYS = [
  'low_confidence',
  'close_call',
  'no_match',
  'explicit',
  'pco_link_changed',
  'other_arrangement',
] as const satisfies readonly ReviewReason[];

/** The anonymous daily usage report: counts and coarse categories only, never names, titles, messages or URLs. */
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
  attention: Record<'ok' | 'frozen' | AttentionReason, number>;
  reviewQueue: Record<ReviewReason, number>;
  syncs: {
    runs: number; ok: number; partial: number; error: number; manual: number; api: number;
    playlistsUpdated: number; playlistsUnchanged: number; playlistsFailed: number;
  };
  songs: { auto: number; pcoLink: number; manual: number; unmatched: number };
  errors: Partial<Record<ErrorKind, number>>;
  settings: { syncIntervalMinutes: number; skipWords: number; customThemes: number; themeIsDefault: boolean };
}
