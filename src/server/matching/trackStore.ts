import { eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { settings as settingsTable, songMatches } from '../db/schema.js';
import { SETTING_SCHEMAS, type Settings } from '../settings/settings.js';
import type { PlanSong, SpotifyTrack } from '../../shared/types.js';
import { pcoSpotifyTrackId } from './resolve.js';

/** What Spotify said about a track and when: `track` null means Spotify answered 404. */
export interface TrackEntry {
  track: SpotifyTrack | null;
  checkedAt: number;
}
export type TrackCache = Map<string, TrackEntry>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Entries checked this recently are kept even when no match or link refers to them. */
const KEEP_RECENT_MS = 30 * DAY_MS;
export const MAX_CACHED_TRACKS = 3000;
const KEY = 'trackCache';

export function loadTrackCache(settings: Settings): TrackCache {
  return new Map(Object.entries(settings.get('trackCache')));
}

/** Track ids that stored matches use (manual or automatic). */
export function trackIdsInUse(db: Db): string[] {
  const rows = db
    .selectDistinct({ id: songMatches.spotifyTrackId })
    .from(songMatches)
    .where(isNotNull(songMatches.spotifyTrackId))
    .all();
  return rows.map((r) => r.id!);
}

/** Track ids that a stored song snapshot's Planning Center links point at. */
function linkedTrackIds(db: Db): Set<string> {
  const out = new Set<string>();
  for (const r of db.select({ json: songMatches.songSnapshotJson }).from(songMatches).where(isNotNull(songMatches.songSnapshotJson)).all()) {
    try {
      const id = pcoSpotifyTrackId(JSON.parse(r.json!) as Pick<PlanSong, 'links'>);
      if (id) out.add(id);
    } catch {
      // an unreadable snapshot refers to nothing
    }
  }
  return out;
}

/** Keeps what is referenced or was checked in the last 30 days, then the newest 3000. Prunes `cache` in place. */
function prune(db: Db, cache: TrackCache, now: number): void {
  const referenced = new Set([...trackIdsInUse(db), ...linkedTrackIds(db)]);
  for (const [id, e] of cache) {
    if (!referenced.has(id) && now - e.checkedAt > KEEP_RECENT_MS) cache.delete(id);
  }
  if (cache.size > MAX_CACHED_TRACKS) {
    const oldest = [...cache].sort((a, b) => a[1].checkedAt - b[1].checkedAt).slice(0, cache.size - MAX_CACHED_TRACKS);
    for (const [id] of oldest) cache.delete(id);
  }
}

/**
 * Prunes the cache and stores it (a no-op when nothing changed). Written straight to the settings table:
 * a settings.changed audit row per run would only be noise, and the cache holds no secrets.
 */
export function saveTrackCache(db: Db, cache: TrackCache, now: Date): void {
  prune(db, cache, now.getTime());
  const valueJson = JSON.stringify(SETTING_SCHEMAS[KEY].parse(Object.fromEntries(cache)));
  const stored = db.select().from(settingsTable).where(eq(settingsTable.key, KEY)).get();
  if ((stored?.valueJson ?? '{}') === valueJson) return;
  db.insert(settingsTable).values({ key: KEY, valueJson }).onConflictDoUpdate({ target: settingsTable.key, set: { valueJson } }).run();
}

/** The stored track cache as a per-run map, and the call that saves it again. */
export function openTrackStore(db: Db, settings: Settings, now: () => Date): { cache: TrackCache; save: () => void } {
  const cache = loadTrackCache(settings);
  return { cache, save: () => saveTrackCache(db, cache, now()) };
}
