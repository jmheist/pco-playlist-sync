import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { MAX_SKIP_WORDS } from '../../shared/planSkip.js';
import { customThemeSchema, MAX_CUSTOM_THEMES } from '../../shared/theme/schema.js';
import { audit, type Actor, type AuditInput } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { settings } from '../db/schema.js';

/** A Spotify track as stored in the track cache (loose on extras, typed on what the app reads). */
const cachedTrackSchema = z.object({
  id: z.string(),
  uri: z.string(),
  name: z.string(),
  artists: z.array(z.string()),
  album: z.string(),
  albumArtUrl: z.string().nullable(),
  durationMs: z.number(),
  explicit: z.boolean(),
});

const validTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const SETTING_SCHEMAS = {
  syncIntervalMinutes: z.number().int().min(15).max(1440),
  matchThreshold: z.number().min(0).max(1),
  closeCallMargin: z.number().min(0).max(1),
  logRetentionDays: z.number().int().min(1).max(3650),
  orgTimeZone: z.string().refine(validTimeZone, 'must be a valid IANA time zone'),
  setupComplete: z.boolean(),
  updateChannel: z.enum(['stable', 'beta']),
  /** Plans whose title contains one of these words are skipped by every playlist. */
  skipWords: z.array(z.string()).max(MAX_SKIP_WORDS),
  /** The Planning Center organization every mapping's IDs belong to. Set by the app, never edited directly. */
  pcoOrgId: z.string().min(1).nullable(),
  /** The Spotify account that owns the playlists. Set by the app, never edited directly. */
  spotifyUserId: z.string().min(1).nullable(),
  /** The active theme: a built-in id or the id of one of customThemes. Set through the theme routes only. */
  themeId: z.string().min(1).max(64),
  /** Themes this app's admins made or imported. Set through the theme routes only. */
  customThemes: z.array(customThemeSchema).max(MAX_CUSTOM_THEMES),
  /** Spotify tracks seen so far, by track id (track null: Spotify answered 404). Kept by the sync, never edited directly. */
  trackCache: z.record(z.string(), z.object({ track: cachedTrackSchema.nullable(), checkedAt: z.number(), usedAt: z.number().optional() })),
  /** Org-local day (YYYY-MM-DD) the overnight track check last finished. Set by the sync. */
  trackRefreshDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  /** Whether the daily anonymous usage report may be sent (the owner's switch). */
  reportingEnabled: z.boolean(),
  /** Whether the owner has been shown the reporting notice (nothing is sent before that). */
  reportingNoticeSeen: z.boolean(),
  /** The last report sent: when, and the exact JSON. Set by the reporter; left out of downloaded backups. */
  reportingLastReport: z.object({ sentAt: z.number().int(), body: z.string().max(16384) }).nullable(),
};

export type SettingsMap = { [K in keyof typeof SETTING_SCHEMAS]: z.infer<(typeof SETTING_SCHEMAS)[K]> };
export type SettingKey = keyof SettingsMap;

export const SETTING_DEFAULTS: SettingsMap = {
  syncIntervalMinutes: 60,
  matchThreshold: 0.75,
  closeCallMargin: 0.05,
  logRetentionDays: 365,
  orgTimeZone: 'UTC',
  setupComplete: false,
  updateChannel: 'stable',
  skipWords: [],
  pcoOrgId: null,
  spotifyUserId: null,
  themeId: 'default',
  customThemes: [],
  trackCache: {},
  trackRefreshDate: null,
  reportingEnabled: true,
  reportingNoticeSeen: false,
  reportingLastReport: null,
};

export interface Settings {
  get<K extends SettingKey>(k: K): SettingsMap[K];
  /** With `auditAs` the same transaction writes that audit row instead of `settings.changed`. */
  set<K extends SettingKey>(k: K, v: SettingsMap[K], actor: Actor, auditAs?: Omit<AuditInput, 'actor'>): void;
}

export interface SettingsOptions {
  /** Called when a stored value is unreadable or invalid. Receives the key only, never the value. */
  warn?: (msg: string, meta: { key: string }) => void;
  /** Called after a value has been stored (e.g. to reschedule the sync when its interval changes). */
  onChange?: (key: SettingKey) => void;
}

export function createSettings(db: Db, opts: SettingsOptions = {}): Settings {
  const warn = opts.warn ?? ((msg: string, meta: { key: string }) => console.warn(msg, meta));

  const readRow = (k: SettingKey) => db.select().from(settings).where(eq(settings.key, k)).get();

  const get = <K extends SettingKey>(k: K): SettingsMap[K] => {
    const row = readRow(k);
    if (!row) return SETTING_DEFAULTS[k];
    try {
      const parsed = SETTING_SCHEMAS[k].safeParse(JSON.parse(row.valueJson));
      if (parsed.success) return parsed.data as SettingsMap[K];
    } catch {
      // fall through to the warning and default
    }
    warn(`Stored setting is invalid; using the default`, { key: k });
    return SETTING_DEFAULTS[k];
  };

  /** What is actually stored: parsed JSON if parseable, else the raw string, null if absent. */
  const rawStored = (k: SettingKey): unknown => {
    const row = readRow(k);
    if (!row) return null;
    try {
      return JSON.parse(row.valueJson) as unknown;
    } catch {
      return row.valueJson;
    }
  };

  return {
    get,
    set(k, v, actor, auditAs) {
      const value = SETTING_SCHEMAS[k].parse(v) as SettingsMap[typeof k];
      const valueJson = JSON.stringify(value);
      db.transaction((tx) => {
        const before = rawStored(k);
        tx.insert(settings)
          .values({ key: k, valueJson })
          .onConflictDoUpdate({ target: settings.key, set: { valueJson } })
          .run();
        audit(
          tx as unknown as Db,
          auditAs
            ? { ...auditAs, actor }
            : { actor, action: 'settings.changed', targetType: 'setting', targetId: k, before, after: value },
        );
      });
      opts.onChange?.(k);
    },
  };
}
