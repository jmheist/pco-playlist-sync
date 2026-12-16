import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// Conventions: all primary keys are text (crypto.randomUUID() unless an external ID is used);
// all timestamps are integer epoch milliseconds exposed as Date (mode 'timestamp_ms');
// *_json columns hold JSON text. Booleans are integer mode 'boolean'.
const ts = (name: string) => integer(name, { mode: 'timestamp_ms' });
const createdAt = () => ts('created_at').notNull().default(sql`(unixepoch() * 1000)`);

export const schemaMeta = sqliteTable('schema_meta', {
  id: integer('id').primaryKey(), // single row, id = 1
  schemaVersion: integer('schema_version').notNull(),
  compatFloor: integer('compat_floor').notNull(),
  appVersion: text('app_version').notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
});

export const secrets = sqliteTable('secrets', {
  key: text('key').primaryKey(),
  ciphertext: text('ciphertext').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['owner', 'admin'] }).notNull(),
    createdAt: createdAt(),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [
    uniqueIndex('users_email_uq').on(t.email),
    // At most one owner, enforced by the database.
    uniqueIndex('users_one_owner_uq').on(t.role).where(sql`${t.role} = 'owner'`),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(), // hash of the session token
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    lastSeenAt: ts('last_seen_at'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const invites = sqliteTable(
  'invites',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    usedBy: text('used_by').references(() => users.id, { onDelete: 'set null' }),
    usedAt: ts('used_at'),
  },
  (t) => [uniqueIndex('invites_token_uq').on(t.tokenHash)],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    prefix: text('prefix').notNull(), // first chars shown in the UI
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [uniqueIndex('api_keys_hash_uq').on(t.keyHash)],
);

export const serviceTypes = sqliteTable('service_types', {
  id: text('id').primaryKey(), // PCO service type ID
  name: text('name').notNull(),
});

export const mappings = sqliteTable(
  'mappings',
  {
    id: text('id').primaryKey(),
    type: text('type', { enum: ['setlist', 'songbook', 'plan'] }).notNull(),
    name: text('name').notNull(), // the current Spotify playlist name (rendered from nameTemplate when set)
    // Name with {plan-title}/{plan-date} placeholders (setlist and plan only); null for a plain name. Migration 0002.
    nameTemplate: text('name_template'),
    // Description with {plan-title}/{plan-date} placeholders (setlist and plan only); null = the default line. Migration 0004.
    descriptionTemplate: text('description_template'),
    // The description text this app last wrote to Spotify for the template; null = never. Migration 0004.
    descriptionLastSet: text('description_last_set'),
    serviceTypeId: text('service_type_id'), // setlist, songbook (and plan, for display)
    planId: text('plan_id'), // plan playlists (the first of planIdsJson when that is set)
    // string[] JSON of the plans a plan playlist follows, in order; null = just planId. Migration 0003.
    planIdsJson: text('plan_ids_json'),
    // string[] JSON of words that skip a plan whose title contains one (this playlist only); null = none. Migration 0003.
    skipWordsJson: text('skip_words_json'),
    spotifyPlaylistId: text('spotify_playlist_id').notNull(),
    isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    pinnedPlanId: text('pinned_plan_id'), // setlist only
    currentPlanId: text('current_plan_id'), // plan the playlist currently reflects
    windowWeeksBack: integer('window_weeks_back').notNull().default(8),
    windowWeeksAhead: integer('window_weeks_ahead').notNull().default(4),
    state: text('state', { enum: ['ok', 'needs_attention', 'frozen'] })
      .notNull()
      .default('ok'),
    attentionReason: text('attention_reason', {
      enum: [
        'choose_plan',
        'no_upcoming',
        'waiting_for_songs',
        'playlist_missing',
        'connection_broken',
        'sync_error',
      ],
    }),
    lastSyncedAt: ts('last_synced_at'),
    // PlanRef JSON (shared/types): the plan a waiting_for_songs mapping waits on; null otherwise.
    attentionPlanJson: text('attention_plan_json'),
    // PlanRef[] JSON: the same-day plans a choose_plan setlist must choose between; null otherwise.
    candidatePlansJson: text('candidate_plans_json'),
    // Tracks in the Spotify playlist after the last successful apply (served to Companion without a Spotify call).
    lastTrackCount: integer('last_track_count'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at')
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [uniqueIndex('mappings_playlist_uq').on(t.spotifyPlaylistId)],
);

// Admin's choice between duplicate plans (same service type, same calendar day). Acts as a pin.
export const mappingPlanChoice = sqliteTable(
  'mapping_plan_choice',
  {
    mappingId: text('mapping_id')
      .notNull()
      .references(() => mappings.id, { onDelete: 'cascade' }),
    planDate: text('plan_date').notNull(), // calendar day YYYY-MM-DD in the PCO org time zone
    chosenPlanId: text('chosen_plan_id').notNull(),
    chosenBy: text('chosen_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('mapping_plan_choice_uq').on(t.mappingId, t.planDate)],
);

// Plans an admin skipped for one playlist (migration 0003).
export const mappingSkip = sqliteTable(
  'mapping_skip',
  {
    mappingId: text('mapping_id')
      .notNull()
      .references(() => mappings.id, { onDelete: 'cascade' }),
    planId: text('plan_id').notNull(),
    skippedBy: text('skipped_by').references(() => users.id, { onDelete: 'set null' }),
    skippedAt: ts('skipped_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.mappingId, t.planId] })],
);

export const songMatches = sqliteTable(
  'song_matches',
  {
    id: text('id').primaryKey(),
    pcoSongId: text('pco_song_id').notNull(),
    // '' when the match is a song-level fallback (SQLite treats NULLs as distinct in unique indexes).
    pcoArrangementId: text('pco_arrangement_id').notNull().default(''),
    spotifyTrackId: text('spotify_track_id'), // null when no match / rejected
    source: text('source', { enum: ['manual', 'pco_link', 'auto'] }).notNull(),
    confidence: real('confidence'),
    needsReview: integer('needs_review', { mode: 'boolean' }).notNull().default(false),
    reviewReason: text('review_reason', {
      enum: ['low_confidence', 'close_call', 'no_match', 'explicit', 'pco_link_changed', 'other_arrangement'],
    }),
    candidatesJson: text('candidates_json'), // top-5 snapshot (SpotifyTrack JSON)
    songSnapshotJson: text('song_snapshot_json'), // PlanSong at resolve time, for the review screen
    pcoLinkAtChoice: text('pco_link_at_choice'),
    updatedBy: text('updated_by'), // user id, API key id, or 'system'
    createdAt: createdAt(),
    updatedAt: ts('updated_at')
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    uniqueIndex('song_matches_song_arr_uq').on(t.pcoSongId, t.pcoArrangementId),
    index('song_matches_review_idx').on(t.needsReview),
  ],
);

export const syncRuns = sqliteTable('sync_runs', {
  id: text('id').primaryKey(),
  trigger: text('trigger', { enum: ['schedule', 'manual', 'api'] }).notNull(),
  startedAt: ts('started_at').notNull(),
  finishedAt: ts('finished_at'),
  status: text('status', { enum: ['running', 'ok', 'partial', 'error'] }).notNull(),
  actorKind: text('actor_kind', { enum: ['user', 'system', 'api_key'] }),
  actorId: text('actor_id'),
  errorsJson: text('errors_json'),
});

export const syncRunItems = sqliteTable(
  'sync_run_items',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => syncRuns.id, { onDelete: 'cascade' }),
    mappingId: text('mapping_id').references(() => mappings.id, { onDelete: 'set null' }),
    result: text('result', { enum: ['unchanged', 'updated', 'skipped', 'error'] }).notNull(),
    addedJson: text('added_json'),
    removedJson: text('removed_json'),
    // SyncedSong[] JSON (shared/types): the PCO songs the desired list was built from and what each resolved to.
    // Feeds the review screen's "used by" (songId/arrangementId) and the playlist's song list.
    songsJson: text('songs_json'),
    error: text('error'),
    // Coarse ErrorKind (shared/report) for failed items; null on success and on rows from before it existed.
    errorKind: text('error_kind'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('sync_run_items_run_idx').on(t.runId)],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    actorKind: text('actor_kind', { enum: ['user', 'system', 'api_key'] }).notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_log_created_idx').on(t.createdAt), index('audit_log_action_idx').on(t.action)],
);
