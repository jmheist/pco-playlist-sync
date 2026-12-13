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
  /** When a sync last served this track (not set for search candidates). Tracks served lately are re-checked overnight. */
  usedAt?: number;
}
export type TrackCache = Map<string, TrackEntry>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Entries checked this recently are kept even when no match or link refers to them. */
const KEEP_RECENT_MS = 30 * DAY_MS;
/** A track a sync served this recently counts as in use (re-checked overnight, kept when pruning). */
export const USED_WINDOW_MS = 14 * DAY_MS;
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

/** In use: stored matches' tracks, plus tracks a sync served in the last 14 days (e.g. through a Planning Center link). */
export function idsInUse(db: Db, cache: TrackCache, now: number): string[] {
  const out = new Set(trackIdsInUse(db));
  for (const [id, e] of cache) if (e.usedAt !== undefined && now - e.usedAt <= USED_WINDOW_MS) out.add(id);
  return [...out];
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
    const served = e.usedAt !== undefined && now - e.usedAt <= USED_WINDOW_MS;
    if (!referenced.has(id) && !served && now - e.checkedAt > KEEP_RECENT_MS) cache.delete(id);
  }
  if (cache.size > MAX_CACHED_TRACKS) {
    const oldest = [...cache].sort((a, b) => a[1].checkedAt - b[1].checkedAt).slice(0, cache.size - MAX_CACHED_TRACKS);
    for (const [id] of oldest) cache.delete(id);
  }
}

/** The entry to keep when two runs saw the same track: the newer check; on a tie the one that is not clean. */
function newer(a: TrackEntry, b: TrackEntry): TrackEntry {
  const pick = a.checkedAt !== b.checkedAt ? (a.checkedAt > b.checkedAt ? a : b) : a.track?.explicit === false && b.track?.explicit !== false ? b : a;
  const usedAt = Math.max(a.usedAt ?? 0, b.usedAt ?? 0);
  return usedAt > 0 ? { ...pick, usedAt } : { track: pick.track, checkedAt: pick.checkedAt };
}

/**
 * Merges `cache` with what is stored now (per id the newer check wins, so a click's fresh answer and a running
 * sync's save cannot overwrite each other), prunes, and stores it (a no-op when nothing changed). `cache` ends up
 * holding the merged result. Written straight to the settings table: a settings.changed audit row per run would
 * only be noise, and the cache holds no secrets. Read, merge and write happen in one synchronous step.
 */
export function saveTrackCache(db: Db, cache: TrackCache, now: Date): void {
  const stored = db.select().from(settingsTable).where(eq(settingsTable.key, KEY)).get();
  let current: TrackCache = new Map();
  if (stored) {
    try {
      current = new Map(Object.entries(SETTING_SCHEMAS[KEY].parse(JSON.parse(stored.valueJson))));
    } catch {
      // unreadable: replaced by this run's map
    }
  }
  for (const [id, e] of current) {
    const mine = cache.get(id);
    cache.set(id, mine ? newer(mine, e) : e);
  }
  prune(db, cache, now.getTime());
  const valueJson = JSON.stringify(SETTING_SCHEMAS[KEY].parse(Object.fromEntries(cache)));
  if ((stored?.valueJson ?? '{}') === valueJson) return;
  db.insert(settingsTable).values({ key: KEY, valueJson }).onConflictDoUpdate({ target: settingsTable.key, set: { valueJson } }).run();
}

/** The stored track cache as a per-run map, and the call that saves it again. */
export function openTrackStore(db: Db, settings: Settings, now: () => Date): { cache: TrackCache; save: () => void } {
  const cache = loadTrackCache(settings);
  return { cache, save: () => saveTrackCache(db, cache, now()) };
}
