import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { mappings, songMatches } from '../db/schema.js';
import {
  chooseMatch,
  ExplicitTrackError,
  listNeedsReview,
  mappingsUsingSong,
  pcoSpotifyTrackId,
  TrackNotFoundError,
} from '../matching/resolve.js';
import { PcoHttpError } from '../pco/http.js';
import { openTrackStore } from '../matching/trackStore.js';
import { searchQueries } from '../matching/score.js';
import { planIdsOf, skipInputFor } from '../mappings/planIds.js';
import { withoutSkipped } from '../../shared/planSkip.js';
import { songbookPlans, songbookRange } from '../planning/songbook.js';
import { syncMapping, type MappingResult } from '../sync/runner.js';
import type { PlanSong, SpotifyTrack } from '../../shared/types.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

/** Spotify dev-mode search returns at most 10 results per query. */
export const REVIEW_SEARCH_LIMIT = 10;

const songKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid id');
const searchQuery = z.object({
  songId: songKey,
  arrangementId: songKey.optional(),
  q: z.string().trim().min(1).max(200).optional(),
});
const chooseSchema = z.object({
  songId: songKey,
  arrangementId: songKey.nullable().default(null),
  // A track ID, spotify:track: URI or open.spotify.com link.
  trackId: z.string().trim().min(1).max(300),
});

/** The stored PCO song snapshot (arrangement row first, then the song-level row), if any. */
function storedSong(db: Db, songId: string, arrangementId: string | null): PlanSong | null {
  const keys = arrangementId ? [arrangementId, ''] : [''];
  for (const arr of keys) {
    const r = db
      .select({ json: songMatches.songSnapshotJson })
      .from(songMatches)
      .where(and(eq(songMatches.pcoSongId, songId), eq(songMatches.pcoArrangementId, arr)))
      .get();
    if (!r?.json) continue;
    try {
      return JSON.parse(r.json) as PlanSong;
    } catch {
      // unreadable snapshot: try the next row
    }
  }
  return null;
}

/** Most plans scanned (read-only GETs) when looking up a song that has no stored snapshot. */
const MAX_LOOKUP_PLANS = 12;

/**
 * The song as PCO has it now, found in the plans the given mappings reflect (setlist/plan: their current plan;
 * songbook: the plans in its window, newest first). Read-only GETs. Null if PCO isn't connected or it's not found.
 */
async function liveSong(ctx: RouteCtx, mappingIds: string[], songId: string, arrangementId: string | null): Promise<PlanSong | null> {
  const s = ctx.services;
  if (!s.pcoConnected()) return null;
  const pco = s.pco();
  const seen = new Set<string>();
  const plans: { st: string; planId: string }[] = [];
  for (const id of mappingIds) {
    const m = s.db.select().from(mappings).where(eq(mappings.id, id)).get();
    if (!m?.serviceTypeId) continue;
    const st = m.serviceTypeId;
    if (m.type === 'songbook') {
      const range = songbookRange(s.now(), m.windowWeeksBack, m.windowWeeksAhead);
      const inWindow = withoutSkipped(
        songbookPlans(await pco.listPlans(st, range), s.now(), m.windowWeeksBack, m.windowWeeksAhead),
        skipInputFor(s, m),
      );
      plans.push(...inWindow.map((p) => ({ st, planId: p.id })));
    } else if (m.type === 'plan') {
      plans.push(...planIdsOf(m).map((planId) => ({ st, planId })));
    } else {
      const planId = m.currentPlanId ?? m.planId;
      if (planId) plans.push({ st, planId });
    }
  }
  for (const p of plans) {
    if (seen.has(p.planId)) continue;
    if (seen.size >= MAX_LOOKUP_PLANS) break;
    seen.add(p.planId);
    let songs: PlanSong[];
    try {
      songs = await pco.getPlanSongs(p.st, p.planId);
    } catch (e) {
      if (e instanceof PcoHttpError && e.status === 404) continue; // a deleted plan: keep checking the others
      throw e;
    }
    const hit = songs.find((x) => x.songId === songId && (arrangementId === null || x.arrangementId === arrangementId));
    if (hit) return hit;
  }
  return null;
}

export function registerReviewRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db } = s;
  const { requireUser } = ctx.guards;

  app.get('/api/review', { preHandler: requireUser }, async () => listNeedsReview(db));

  app.get('/api/review/count', { preHandler: requireUser }, async () => ({ count: listNeedsReview(db).length }));

  // Searches Spotify for a replacement. Explicit (or unknown-explicit) tracks are never offered.
  app.get('/api/review/search', { preHandler: requireUser }, async (req) => {
    const { songId, arrangementId, q } = searchQuery.parse(req.query);
    let queries: string[];
    if (q) {
      queries = [q];
    } else {
      const song = storedSong(db, songId, arrangementId ?? null);
      if (!song) throw new ApiError(400, 'query_required', 'Enter something to search for');
      queries = searchQueries(song, []).slice(0, 2);
    }
    const seen = new Map<string, SpotifyTrack>();
    for (const query of queries) {
      for (const t of await s.spotify.search(query, REVIEW_SEARCH_LIMIT)) {
        if (t.explicit === false && !seen.has(t.id)) seen.set(t.id, t);
      }
    }
    return [...seen.values()];
  });

  /** Syncs each mapping; a failure (Spotify down, PCO disconnected, ...) becomes that mapping's error result. */
  async function resync(targets: { mappingId: string; name: string }[], actor: Actor): Promise<MappingResult[]> {
    const out: MappingResult[] = [];
    const trigger = actor.kind === 'api_key' ? 'api' : 'manual';
    for (const t of targets) {
      try {
        out.push(await syncMapping(s.syncCtx(), t.mappingId, trigger, actor));
      } catch (e) {
        const m = db.select().from(mappings).where(eq(mappings.id, t.mappingId)).get();
        out.push({
          mappingId: t.mappingId,
          name: t.name,
          result: 'error',
          state: m?.state ?? 'needs_attention',
          attentionReason: m?.attentionReason ?? null,
          added: [],
          removed: [],
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return out;
  }

  app.post('/api/review/choose', { preHandler: requireUser }, async (req) => {
    const { songId, arrangementId, trackId } = chooseSchema.parse(req.body);
    const usedBy = mappingsUsingSong(db, songId, arrangementId);
    // The song's current PCO link is stored with the choice, else the next resolve sees a "changed" link.
    // Read live from PCO (GET only): a song resolved via its PCO link has no snapshot, and an older snapshot
    // can predate a link added since. The stored snapshot is the fallback when PCO can't be read.
    let song: PlanSong | null = null;
    try {
      song = await liveSong(ctx, usedBy.map((u) => u.mappingId), songId, arrangementId);
    } catch (e) {
      req.log.warn({ err: e }, 'Could not read the song from Planning Center; using the stored snapshot');
    }
    song ??= storedSong(db, songId, arrangementId);
    const currentLink = song ? pcoSpotifyTrackId(song) : null;
    try {
      const store = openTrackStore(db, s.settings, s.now);
      try {
        await chooseMatch({ db, spotify: s.spotify, trackCache: store.cache, now: s.now }, req.actor!, songId, arrangementId, trackId, currentLink);
      } finally {
        try {
          store.save(); // the fresh answer replaces what the cache held (also when it was explicit or missing)
        } catch (e) {
          req.log.warn({ err: e }, 'Could not store the track cache'); // must not hide the error from chooseMatch
        }
      }
    } catch (e) {
      if (e instanceof ExplicitTrackError) throw new ApiError(400, 'explicit_track', 'Explicit tracks cannot be used');
      if (e instanceof TrackNotFoundError) throw new ApiError(404, 'track_not_found', 'That Spotify track was not found');
      throw e;
    }
    const chosen = db
      .select({ trackId: songMatches.spotifyTrackId })
      .from(songMatches)
      .where(and(eq(songMatches.pcoSongId, songId), eq(songMatches.pcoArrangementId, arrangementId ?? '')))
      .get();
    const syncs = await resync(usedBy, req.actor!);
    return { songId, arrangementId, trackId: chosen?.trackId ?? null, syncs };
  });
}
