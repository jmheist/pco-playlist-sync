// Typed wrappers for the app's own JSON API. Same-origin only; every write sends a JSON body.
import type { AttentionReason, MappingState, PlanRef, PlanSong, PlaylistType, ReviewReason, SpotifyTrack, SyncedSong, WaitingPlanRef } from '../shared/types';
import type { ReportV1 } from '../shared/report';
import type { ThemeData, ThemeEntry } from '../shared/theme/model';
export type { ThemeData, ThemeEntry };

/** Dates arrive as ISO strings over JSON. */
type Iso = string;

export type Role = 'owner' | 'admin';
export interface PublicUser {
  id: string;
  email: string;
  role: Role;
}
export interface SetupStatus {
  needsOwner: boolean;
  pcoConnected: boolean;
  spotifyConnected: boolean;
  setupComplete: boolean;
}
export interface ReportingState {
  enabled: boolean;
  noticeSeen: boolean;
  forcedOff: boolean;
  lastSentAt: number | null;
  lastBody: ReportV1 | null;
}
export interface Connections {
  pco: {
    connected: boolean;
    orgName: string | null;
    needsReconnect: boolean;
    versionUnsupported: boolean;
    tokenPageUrl: string;
    /** The saved personal access token's application ID (never the secret). Older servers leave it out. */
    appId?: string | null;
  };
  spotify: {
    appConfigured: boolean;
    connected: boolean;
    displayName: string | null;
    /** The saved app's client ID (never the secret). */
    clientId: string | null;
    needsReconnect: boolean;
    premiumRequired: boolean;
    /** The redirect URI to register with Spotify, and how sign-in returns (same as POST /spotify/start). */
    redirectUri: string;
    mode: 'direct' | 'paste';
  };
}
export interface SpotifyStart {
  authorizeUrl: string;
  redirectUri: string;
  mode: 'direct' | 'paste';
}
export interface ServiceType {
  id: string;
  name: string;
}
export interface Plan {
  id: string;
  serviceTypeId: string;
  title: string | null;
  firstTimeStart: Iso;
  lastTimeEnd: Iso;
  songCount: number;
}
export interface OwnPlaylist {
  id: string;
  name: string;
  public: boolean;
  trackCount: number;
  imageUrl: string | null;
  inUseByMappingId: string | null;
}
export interface Mapping {
  id: string;
  type: PlaylistType;
  name: string;
  /** The name as typed, with {plan-title}/{plan-date} placeholders; null for a plain name. */
  nameTemplate: string | null;
  /** The description as typed, with {plan-title}/{plan-date} placeholders; null = the default line. */
  description: string | null;
  serviceTypeId: string | null;
  serviceTypeName: string | null;
  planId: string | null;
  planTitle: string | null;
  /** Plans playlists: every chosen plan id (planId is the first). Other kinds: [] or the one plan. */
  planIds: string[];
  /** The chosen plans Planning Center answered for, in date order. Plans whose lookup failed are in planIds only. */
  plans: PlanRefLite[];
  /** Chosen plans Planning Center says no longer exist (planIds minus these is what the playlist follows). */
  missingPlanIds: string[];
  /** How many chosen plans Planning Center no longer has. */
  missingPlanCount: number;
  /** Setlists and songbooks: words that skip a plan for this playlist only. */
  skipWords: string[];
  /** Setlists and songbooks: plans skipped one at a time. */
  skippedPlanIds: string[];
  spotifyPlaylistId: string;
  public: boolean;
  enabled: boolean;
  pinnedPlanId: string | null;
  currentPlanId: string | null;
  weeksBack: number;
  weeksAhead: number;
  state: MappingState;
  attentionReason: AttentionReason | null;
  lastSyncedAt: Iso | null;
  /** Tracks on the Spotify playlist after the last successful sync; null before the first one. */
  trackCount: number | null;
  /** waiting_for_songs: the plan the last sync is waiting on, and the past plan the playlist is playing meanwhile. */
  attentionPlan: WaitingPlanRef | null;
  /** choose_plan: the same-day plans the last sync found; choose-plan accepts only these. */
  candidatePlans: PlanRef[] | null;
  createdAt: Iso;
  updatedAt: Iso;
}
/** One song of a mapping's latest list, as the sync resolved it. */
export type MappingSong = SyncedSong;
export type { PlanRef };
/** A plan as a Plans playlist lists its chosen plans. */
export interface PlanRefLite {
  id: string;
  title: string | null;
  date: string;
}
export type PlaylistChoice = { existingId: string } | { create: { name?: string; public?: boolean } };
export interface CreateMapping {
  type: PlaylistType;
  serviceTypeId: string;
  planId?: string;
  /** Plans playlists: 1 to 20 plans. */
  planIds?: string[];
  playlist: PlaylistChoice;
  /** The description template; omitted or blank = the default line. */
  description?: string | null;
  weeksBack?: number;
  weeksAhead?: number;
  confirmReplace: boolean;
}
export interface UpdateMapping {
  name?: string;
  /** The description template; null = back to the default line. */
  description?: string | null;
  /** Follow another service type (a plan playlist also needs planId from it). */
  serviceTypeId?: string;
  /** Plan playlists: follow another plan. */
  planId?: string;
  /** Plans playlists: the whole new set of plans (1 to 20). */
  planIds?: string[];
  /** Setlists and songbooks: skip plans whose title contains any of these. */
  skipWords?: string[];
  enabled?: boolean;
  public?: boolean;
  weeksBack?: number;
  weeksAhead?: number;
  playlist?: PlaylistChoice;
  confirmReplace?: boolean;
}
export interface MappingResult {
  mappingId: string;
  name: string;
  result: 'unchanged' | 'updated' | 'skipped' | 'error';
  state: MappingState;
  attentionReason: AttentionReason | null;
  added: string[];
  removed: string[];
  candidatePlanIds?: string[];
  waitingForPlanId?: string;
  error?: string;
}
export interface MappingWithSync {
  mapping: Mapping;
  sync: MappingResult | null;
}
export interface SyncRunSummary {
  runId: string;
  trigger: string;
  status: 'ok' | 'partial' | 'error';
  startedAt: Iso;
  finishedAt: Iso;
  results: MappingResult[];
  error?: string;
}
export interface SyncRun {
  id: string;
  trigger: string;
  status: string;
  startedAt: Iso;
  finishedAt: Iso | null;
  actorKind: string | null;
  actorId: string | null;
  errors: unknown;
}
export interface SyncRunDetail extends SyncRun {
  items: {
    id: string;
    mappingId: string | null;
    mappingName: string | null;
    result: string;
    added: unknown;
    removed: unknown;
    error: string | null;
    startedAt: Iso;
    finishedAt: Iso | null;
  }[];
}
export interface ReviewItem {
  songId: string;
  arrangementId: string | null;
  song: PlanSong;
  current: SpotifyTrack | null;
  candidates: SpotifyTrack[];
  reason: ReviewReason;
  usedBy: { mappingId: string; name: string }[];
  otherArrangementName?: string | null;
}
export interface AuditEntry {
  id: string;
  actor: { kind: 'user'; userId: string } | { kind: 'api_key'; keyId: string } | { kind: 'system' };
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  createdAt: Iso;
}
export interface AuditFilters {
  action?: string;
  actorUserId?: string;
  targetId?: string;
  text?: string;
  from?: string;
  to?: string;
}
export interface UserRow extends PublicUser {
  createdAt: Iso;
  lastLoginAt: Iso | null;
}
export interface Settings {
  syncIntervalMinutes: number;
  matchThreshold: number;
  closeCallMargin: number;
  logRetentionDays: number;
  orgTimeZone: string;
  updateChannel: 'stable' | 'beta';
  /** Skip plans whose title contains any of these, in every setlist and songbook. */
  skipWords: string[];
  setupComplete: boolean;
}
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: Iso;
  lastUsedAt: Iso | null;
  revokedAt: Iso | null;
}
export interface Backup {
  file: string;
  appVersion: string | null;
  schemaVersion: number | null;
  createdAt: Iso;
  sizeBytes: number;
}
export interface UpdateCheck {
  current: string;
  channel: 'stable' | 'beta';
  update: { latest: string; newer: boolean; notesUrl: string } | null;
}

/** An API answer other than 2xx: `code` is the server's stable error code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let onUnauthorized: (() => void) | null = null;
/** Called on any 401 except a failed sign-in (the App sends the visitor to /login). */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (method !== 'GET') {
    // The CSRF guard wants JSON on every write; an empty object keeps Fastify's JSON parser happy too.
    if (body instanceof Blob) {
      // A backup file goes up as raw bytes; the server accepts this content type only on the two backup-upload URLs.
      init.headers = { Accept: 'application/json', 'Content-Type': 'application/octet-stream' };
      init.body = body;
    } else {
      init.headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body ?? {});
    }
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'network_error', 'Could not reach the app');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const b = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const code = typeof b.code === 'string' ? b.code : `http_${res.status}`;
    const message = typeof b.error === 'string' ? b.error : `Request failed (HTTP ${res.status})`;
    // The footer probes diagnostics on every page, signed in or not, so its 401 must not send anyone to sign in.
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/diagnostics') onUnauthorized?.();
    throw new ApiError(res.status, code, message, b);
  }
  return data as T;
}

const get = <T>(path: string) => request<T>('GET', path);
const enc = encodeURIComponent;

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

export const api = {
  theme: () => get<ThemeEntry>('/api/theme'),
  themes: () => get<{ activeId: string; themes: ThemeEntry[] }>('/api/themes'),
  activateTheme: (id: string) => request<ThemeEntry>('PUT', '/api/theme', { id }),
  createTheme: (d: ThemeData) => request<ThemeEntry>('POST', '/api/themes', d),
  updateTheme: (id: string, d: ThemeData) => request<ThemeEntry>('PUT', `/api/themes/${enc(id)}`, d),
  deleteTheme: (id: string) => request<void>('DELETE', `/api/themes/${enc(id)}`),
  importTheme: (file: unknown) =>
    request<ThemeEntry>('POST', '/api/themes/import', file).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 413) throw new ApiError(400, 'invalid_theme_file', 'Theme file is too large');
      throw e;
    }),
  health: () => get<{ status: string; version: string }>('/api/health'),

  // ---- auth / invites ----
  login: (email: string, password: string) => request<PublicUser>('POST', '/api/auth/login', { email, password }),
  logout: () => request<void>('POST', '/api/auth/logout'),
  me: () => get<PublicUser>('/api/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('POST', '/api/auth/password', { currentPassword, newPassword }),
  checkInvite: (token: string) => get<{ valid: boolean }>(`/api/invites/${enc(token)}`),
  acceptInvite: (token: string, email: string, password: string) =>
    request<PublicUser>('POST', `/api/invites/${enc(token)}/accept`, { email, password }),

  // ---- setup ----
  setupStatus: () => get<SetupStatus>('/api/setup/status'),
  createOwner: (email: string, password: string) => request<PublicUser>('POST', '/api/setup/owner', { email, password }),
  completeSetup: (body?: { reportingEnabled?: boolean }) => request<{ setupComplete: true }>('POST', '/api/setup/complete', body),

  // ---- usage reporting and diagnostics ----
  reporting: () => get<ReportingState>('/api/reporting'),
  setReporting: (patch: { enabled?: boolean; noticeSeen?: boolean }) => request<ReportingState>('PATCH', '/api/reporting', patch),
  diagnostics: () => get<{ text: string }>('/api/diagnostics'),

  // ---- connections ----
  connections: () => get<Connections>('/api/connections'),
  setPco: (appId: string, secret: string) =>
    request<{ connected: true; orgName: string; timeZone: string }>('PUT', '/api/connections/pco', { appId, secret }),
  setSpotifyApp: (clientId: string, clientSecret: string) =>
    request<{ appConfigured: true; connected: boolean }>('PUT', '/api/connections/spotify/app', { clientId, clientSecret }),
  startSpotify: (returnTo?: 'setup' | 'settings') =>
    request<SpotifyStart>('POST', '/api/connections/spotify/start', returnTo ? { returnTo } : undefined),
  completeSpotify: (callbackUrl: string) =>
    request<{ connected: true; displayName: string }>('POST', '/api/connections/spotify/complete', { callbackUrl }),
  serviceTypes: () => get<ServiceType[]>('/api/pco/service-types'),
  plans: (serviceTypeId: string, range: { from?: string; to?: string } = {}) =>
    get<Plan[]>(`/api/pco/service-types/${enc(serviceTypeId)}/plans${query(range)}`),
  spotifyPlaylists: () => get<OwnPlaylist[]>('/api/spotify/playlists'),

  // ---- mappings ----
  mappings: () => get<Mapping[]>('/api/mappings'),
  mapping: (id: string) => get<Mapping>(`/api/mappings/${enc(id)}`),
  createMapping: (body: CreateMapping) => request<MappingWithSync>('POST', '/api/mappings', body),
  updateMapping: (id: string, body: UpdateMapping) => request<MappingWithSync>('PATCH', `/api/mappings/${enc(id)}`, body),
  deleteMapping: (id: string) => request<void>('DELETE', `/api/mappings/${enc(id)}`),
  recreatePlaylist: (id: string) => request<MappingWithSync>('POST', `/api/mappings/${enc(id)}/recreate-playlist`),
  pinPlan: (id: string, planId: string | null) => request<MappingWithSync>('POST', `/api/mappings/${enc(id)}/pin`, { planId }),
  choosePlan: (id: string, planId: string) => request<MappingWithSync>('POST', `/api/mappings/${enc(id)}/choose-plan`, { planId }),
  skipPlan: (id: string, planId: string) => request<MappingWithSync>('POST', `/api/mappings/${enc(id)}/skip`, { planId }),
  unskipPlan: (id: string, planId: string) => request<MappingWithSync>('DELETE', `/api/mappings/${enc(id)}/skip/${enc(planId)}`),
  mappingSongs: (id: string) => get<{ songs: MappingSong[] }>(`/api/mappings/${enc(id)}/songs`),

  // ---- review ----
  review: () => get<ReviewItem[]>('/api/review'),
  reviewCount: () => get<{ count: number }>('/api/review/count'),
  reviewSearch: (songId: string, arrangementId?: string | null, q?: string) =>
    get<SpotifyTrack[]>(`/api/review/search${query({ songId, arrangementId: arrangementId ?? undefined, q })}`),
  chooseTrack: (songId: string, arrangementId: string | null, trackId: string) =>
    request<{ songId: string; arrangementId: string | null; trackId: string | null; syncs: MappingResult[] }>(
      'POST',
      '/api/review/choose',
      { songId, arrangementId, trackId },
    ),

  // ---- sync ----
  syncAll: () => request<SyncRunSummary>('POST', '/api/sync/all'),
  syncMapping: (id: string) => request<MappingResult>('POST', `/api/sync/mappings/${enc(id)}`),
  syncRuns: (limit?: number) => get<SyncRun[]>(`/api/sync/runs${query({ limit })}`),
  syncRun: (id: string) => get<SyncRunDetail>(`/api/sync/runs/${enc(id)}`),

  // ---- logs ----
  audit: (filters: AuditFilters & { limit?: number; cursor?: string } = {}) =>
    get<{ items: AuditEntry[]; nextCursor: string | null }>(`/api/logs/audit${query({ ...filters })}`),
  /** A link (not a fetch): the browser downloads the CSV. */
  auditCsvUrl: (filters: AuditFilters = {}) => `/api/logs/audit.csv${query({ ...filters })}`,

  // ---- users ----
  users: () => get<UserRow[]>('/api/users'),
  createInvite: () => request<{ url: string; expiresAt: Iso }>('POST', '/api/users/invites'),
  removeUser: (id: string) => request<void>('DELETE', `/api/users/${enc(id)}`),
  transferOwnership: (id: string) => request<{ ok: true }>('POST', `/api/users/${enc(id)}/transfer-ownership`),
  resetPassword: (id: string) => request<{ tempPassword: string }>('POST', `/api/users/${enc(id)}/reset-password`),

  // ---- settings ----
  settings: () => get<Settings>('/api/settings'),
  updateSettings: (patch: Partial<Omit<Settings, 'setupComplete'>>) => request<Settings>('PATCH', '/api/settings', patch),
  apiKeys: () => get<ApiKey[]>('/api/api-keys'),
  createApiKey: (name: string) => request<{ id: string; name: string; prefix: string; key: string }>('POST', '/api/api-keys', { name }),
  revokeApiKey: (id: string) => request<void>('DELETE', `/api/api-keys/${enc(id)}`),
  backups: () => get<Backup[]>('/api/backups'),
  /** The owner's download link: a plain attachment, so the browser saves it. */
  backupDownloadUrl: '/api/backups/download',
  /** Uploads a backup file; the answer names the saved copy, which restoreBackup then restores. */
  uploadBackup: (file: File) => request<{ file: string }>('POST', '/api/backups/upload', file),
  /** First-run only: replaces the empty database with a backup file. The app then restarts. */
  setupRestore: (file: File) => request<{ restarting: true }>('POST', '/api/setup/restore', file),
  restoreBackup: (file: string) =>
    request<{ restoring: string; restarting: true }>('POST', `/api/backups/${enc(file)}/restore`, { confirm: true }),
  updates: () => get<UpdateCheck>('/api/updates'),
};

/** Friendly text for the server's error codes. */
const MESSAGES: Record<string, string> = {
  network_error: 'Couldn’t reach the app. Check the connection and try again.',
  unauthorized: 'Your session has ended. Sign in again.',
  invalid_credentials: 'Email or password is incorrect.',
  forbidden: 'Only the owner can do that.',
  not_found: 'That item no longer exists. Reload the page.',
  invalid_invite: 'This invite link has expired or was already used. Ask an admin for a new one.',
  invalid_email: 'Enter a valid email address.',
  email_taken: 'An account with that email already exists. Sign in instead.',
  owner_exists: 'Setup already created an owner. Sign in instead.',
  wrong_password: 'The current password is incorrect.',
  rate_limited: 'Too many wrong passwords. Wait 15 minutes and try again.',
  bad_origin: 'The request was refused because it came from another address. Open the app at its usual address and try again.',
  unsupported_media_type: 'The request was refused. Reload the page and try again.',
  restarting: 'The app is restarting after a backup restore. Try again in a few seconds.',
  restart_in_progress: 'A restore is already in progress. Wait for the app to restart.',
  setup_incomplete: 'Connect Planning Center and Spotify before finishing setup.',
  pco_auth_failed: 'Planning Center didn’t accept these credentials. Check the client ID and secret.',
  pco_unavailable: 'Planning Center isn’t responding right now. Try again in a minute.',
  pco_not_connected: 'Planning Center isn’t connected yet. Connect it in setup.',
  pco_reconnect_required: 'Planning Center rejected the saved credentials. Enter a new client ID and secret.',
  pco_version_unsupported:
    'Planning Center no longer supports the API version this release of the app uses. Update the app; your credentials are fine.',
  pco_org_mismatch:
    'These credentials belong to a different Planning Center organization. Your playlists are linked to the current one, so nothing was changed. Create the token while signed in to the same organization.',
  spotify_app_not_configured: 'Enter the Spotify app’s client ID and secret first.',
  spotify_auth_failed: 'Spotify sign-in didn’t finish. Start the sign-in again and paste the whole address from the browser.',
  spotify_reconnect_required: 'The Spotify sign-in has expired or was revoked. Sign in to Spotify again.',
  spotify_unavailable: 'Spotify isn’t answering right now, or has asked the app to slow down for a while. Try again in a few minutes.',
  spotify_error: 'Spotify refused the request. Try again; if it keeps happening, check the logs.',
  confirm_replace_required: 'This playlist already has tracks. Confirm that they can be replaced.',
  playlist_in_use: 'That playlist is already used by another mapping. Pick a different one or create a new playlist.',
  playlist_not_owned: 'Only playlists owned by the connected Spotify account can be used.',
  playlist_missing: 'The Spotify playlist no longer exists. Recreate it or pick another.',
  unknown_service_type: 'That service type wasn’t found in Planning Center. Reload and pick again.',
  unknown_plan: 'That plan wasn’t found in Planning Center. Reload and pick again.',
  plan_ended: 'That plan has already ended. Pick an upcoming one.',
  explicit_track: 'Explicit tracks can’t be used.',
  query_required: 'Type something to search for.',
  playlist_not_missing: 'That playlist isn’t missing any more. Reload the page.',
  not_a_setlist: 'Only setlists can be pinned to a plan.',
  not_a_candidate: 'That plan isn’t one of the plans offered. Refresh the playlist and choose again.',
  restore_failed: 'The restore couldn’t start. Check the logs and try again.',
  track_not_found: 'That Spotify track wasn’t found.',
  too_many_themes: 'You have 20 themes, the most allowed. Delete one to add another.',
  invalid_theme_file: 'This file isn’t a theme this app can read. Choose a file exported from PCO Playlist Sync.',
  builtin_theme_readonly: 'Built-in themes can’t be changed. Create a theme instead.',
  unknown_theme: 'That theme no longer exists. Reload the page.',
  internal_error: 'Something went wrong on the server. Check the logs and try again.',
};

/** Codes whose server text is already specific and safe to show (e.g. password length rules). */
const SERVER_TEXT = new Set(['weak_password', 'invalid_request', 'invalid_range', 'confirm_required']);

export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    if (SERVER_TEXT.has(err.code)) return err.message;
    return MESSAGES[err.code] ?? err.message;
  }
  return 'Something went wrong. Try again.';
}
