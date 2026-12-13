import { SpotifyUnavailableError } from '../spotify/auth.js';
import { idsInUse } from '../matching/trackStore.js';
import { localDay } from '../planning/setlist.js';
import type { SyncCtx } from './desired.js';

/** The most tracks one overnight check asks Spotify about. */
export const MAX_NIGHTLY_CHECKS = 150;
/** Pause between two requests of the overnight check. */
export const CHECK_SPACING_MS = 1000;
/** The check starts once the org-local time is past this hour. */
const START_HOUR = 3;
const SYSTEM = { kind: 'system' } as const;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Hour of day (0-23) of `date` in `timeZone`. */
function localHour(date: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(date);
  return Number(h) % 24;
}

/**
 * Overnight check, at the start of a scheduled run: once a day after 03:00 org time, re-asks Spotify about the
 * least recently checked tracks that stored matches use (at most 150, one second apart), oldest first.
 * Rate limited (or any other failure): stops, keeps what it checked, leaves the day unmarked so the next run
 * tries again, and lets the sync carry on. A track that is now explicit is updated in the cache; resolving then
 * refuses it the usual way.
 */
export async function refreshTracksIfDue(ctx: SyncCtx): Promise<void> {
  const now = ctx.now();
  const zone = ctx.settings.get('orgTimeZone');
  const today = localDay(now, zone);
  if (localHour(now, zone) < START_HOUR || ctx.settings.get('trackRefreshDate') === today) return;

  const sleep = ctx.sleep ?? defaultSleep;
  const inUse = idsInUse(ctx.db, ctx.trackCache, now.getTime()).map((id) => ({ id, checkedAt: ctx.trackCache.get(id)?.checkedAt ?? 0 }));
  const doneToday = inUse.filter((e) => localDay(new Date(e.checkedAt), zone) === today).length;
  const due = inUse
    .filter((e) => localDay(new Date(e.checkedAt), zone) !== today) // already checked today (an earlier run got further)
    .sort((a, b) => a.checkedAt - b.checkedAt || (a.id < b.id ? -1 : 1))
    .slice(0, Math.max(0, MAX_NIGHTLY_CHECKS - doneToday)); // the cap is for the night, not the run
  try {
    for (const [i, { id }] of due.entries()) {
      if (i > 0) await sleep(CHECK_SPACING_MS);
      const [t] = await ctx.spotify.getTracks([id]);
      const old = ctx.trackCache.get(id);
      // A 404 never replaces a track we know: it keeps its old checkedAt and is tried again later.
      if (!t && old?.track) continue;
      ctx.trackCache.set(id, { ...old, track: t ?? null, checkedAt: ctx.now().getTime() });
    }
  } catch (e) {
    const why = e instanceof SpotifyUnavailableError ? 'Spotify is rate limiting or unavailable' : 'an error';
    ctx.log?.(`Overnight track check stopped early (${why}); it will try again on the next run`);
    return;
  }
  ctx.settings.set('trackRefreshDate', today, SYSTEM);
}
