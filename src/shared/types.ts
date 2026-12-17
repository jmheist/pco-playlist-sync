export type PlaylistType = 'setlist' | 'songbook' | 'plan';
export type MappingState = 'ok' | 'needs_attention' | 'frozen';
export type AttentionReason =
  'choose_plan' | 'no_upcoming' | 'waiting_for_songs' | 'playlist_missing' | 'connection_broken' | 'sync_error';

export interface PlanSummary {
  id: string; serviceTypeId: string; title: string | null;
  firstTimeStart: Date; lastTimeEnd: Date; songCount: number;
}
export interface SongLink { url: string; kind: 'spotify' | 'youtube' | 'apple_music' | 'other'; source: 'arrangement' | 'song' }
export interface PlanSong {
  itemId: string; sequence: number; songId: string; arrangementId: string | null;
  title: string; author: string | null; ccli: string | null;
  arrangementName: string | null; key: string | null; bpm: number | null; links: SongLink[];
}
export interface SpotifyTrack {
  id: string; uri: string; name: string; artists: string[]; album: string;
  albumArtUrl: string | null; durationMs: number; explicit: boolean;
}
export type MatchSource = 'manual' | 'pco_link' | 'auto';
export type ReviewReason = 'low_confidence' | 'close_call' | 'no_match' | 'explicit' | 'pco_link_changed' | 'other_arrangement';

/** A plan as the sync saw it: `date` is the calendar day in the PCO organization's time zone, `time` the first service start (ISO). */
export interface PlanRef { id: string; title: string | null; date: string; time: string }

/** The plan a setlist waits on; `showing` is the past plan whose songs fill the playlist meanwhile, when there is one. */
export type WaitingPlanRef = PlanRef & { showing?: PlanRef };

/** One PCO song of a mapping's desired list and what the sync resolved it to (stored per sync run item). */
export interface SyncedSong {
  songId: string; arrangementId: string | null;
  title: string | null; author: string | null;
  trackId: string | null; source: MatchSource | null; reviewReason: ReviewReason | null;
  track: { id: string; name: string; artists: string[] } | null;
}

/** Every action the audit log records (shared by the server and the log filters in the UI). */
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'user.owner_created',
  'user.invite_created',
  'user.invite_accepted',
  'user.removed',
  'user.password_reset',
  'user.password_changed',
  'owner.transferred',
  'settings.changed',
  'connection.pco_set',
  'connection.spotify_app_set',
  'connection.spotify_connected',
  'connection.spotify_broken',
  'connection.spotify_refused',
  'connection.pco_refused',
  'mapping.created',
  'mapping.updated',
  'mapping.deleted',
  'mapping.pinned',
  'mapping.plan_chosen',
  'plan.skipped',
  'plan.unskipped',
  'match.chosen',
  'sync.run',
  'playlist.changed',
  'playlist.renamed',
  'playlist.description_set',
  'apikey.created',
  'apikey.revoked',
  'backup.restored',
  'backup.downloaded',
  'theme.changed',
  'theme.saved',
  'theme.deleted',
  'theme.imported',
  'reporting.sent',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
