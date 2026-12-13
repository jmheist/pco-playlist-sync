import { and, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { audit, type Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { mappings, songMatches, syncRunItems } from '../db/schema.js';
import type { Settings } from '../settings/settings.js';
import type { SpotifyClient } from '../spotify/client.js';
import type { MatchSource, PlanSong, ReviewReason, SpotifyTrack } from '../../shared/types.js';
import { rankCandidates, searchQueries } from './score.js';
import type { TrackCache } from './trackStore.js';
import { fetchHintTitles } from './videoTitles.js';

export type ResolveCtx = {
  db: Db;
  spotify: SpotifyClient;
  settings: Settings;
  /** Every track fetched or searched so far, with when it was checked. A sync reuses an entry whatever its age. */
  trackCache: TrackCache;
  /** The clock for `checkedAt` (default: the system clock). */
  now?: () => Date;
  /** Injectable fetch for YouTube hint titles. */
  fetch?: typeof fetch;
};

export interface Resolved {
  track: SpotifyTrack | null;
  source: MatchSource;
  needsReview: ReviewReason | null;
}

export interface ReviewItem {
  songId: string;
  arrangementId: string | null;
  song: PlanSong;
  current: SpotifyTrack | null;
  candidates: SpotifyTrack[];
  reason: ReviewReason;
  usedBy: { mappingId: string; name: string }[];
  /** For reason 'other_arrangement': the arrangement the suggested choice was made for (null if its name isn't known). */
  otherArrangementName?: string | null;
}

export class ExplicitTrackError extends Error {
  readonly trackIds: string[];
  constructor(trackIds: string | string[]) {
    const ids = typeof trackIds === 'string' ? [trackIds] : trackIds;
    super(
      `${ids.length === 1 ? 'Track' : 'Tracks'} ${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} explicit ` +
        '(or the explicit flag is unknown) and cannot be used',
    );
    this.name = 'ExplicitTrackError';
    this.trackIds = ids;
  }
}
export class TrackNotFoundError extends Error {
  constructor(trackId: string) {
    super(`Spotify track ${trackId} was not found`);
    this.name = 'TrackNotFoundError';
  }
}

const KEEP = 5;
/** Bump when scoring changes so rows still in review search once more. Stored inside songSnapshotJson. */
export const MATCHER_VERSION = 2;

const snapshotOf = (song: PlanSong): string => JSON.stringify({ ...song, matcherVersion: MATCHER_VERSION });

function snapshotCurrent(json: string | null, song: PlanSong): boolean {
  if (!json) return false;
  try {
    const s = JSON.parse(json) as Partial<PlanSong> & { matcherVersion?: number };
    if (s.matcherVersion !== MATCHER_VERSION) return false;
    const pick = (x: Partial<PlanSong>) => JSON.stringify([x.title, x.author, x.arrangementName, x.links]);
    return pick(s) === pick(song);
  } catch {
    return false;
  }
}
type Row = typeof songMatches.$inferSelect;

/** Track ID from an open.spotify.com/track/<id> URL or spotify:track:<id> URI; null for anything else. */
export function parseSpotifyTrackId(value: string): string | null {
  const v = value.trim();
  const uri = /^spotify:track:([A-Za-z0-9]+)$/.exec(v);
  if (uri) return uri[1]!;
  const url = /^https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)(?:[/?#]|$)/i.exec(v);
  return url ? url[1]! : null;
}

/** Normalised id of the song's Spotify link: arrangement links first, then song links. */
export function pcoSpotifyTrackId(song: Pick<PlanSong, 'links'>): string | null {
  const spotify = song.links.filter((l) => l.kind === 'spotify');
  for (const source of ['arrangement', 'song'] as const) {
    for (const l of spotify) {
      if (l.source !== source) continue;
      const id = parseSpotifyTrackId(l.url);
      if (id) return id;
    }
  }
  return null;
}

type TrackCtx = { spotify: SpotifyClient; trackCache: TrackCache; now?: () => Date };
const stamp = (ctx: Pick<TrackCtx, 'now'>): number => (ctx.now ? ctx.now() : new Date()).getTime();

/** How stale `usedAt` may get before a sync stamps it again (keeps the stored cache from changing every run). */
const USED_STAMP_EVERY_MS = 12 * 60 * 60 * 1000;

/** A cached track (null: Spotify said 404) is used as is; Spotify is asked only for an id not cached yet. */
async function getTrack(ctx: TrackCtx, id: string): Promise<SpotifyTrack | undefined> {
  const hit = ctx.trackCache.get(id);
  const entry = hit ?? (await fetchTrack(ctx, id), ctx.trackCache.get(id)!);
  const now = stamp(ctx);
  if (entry.usedAt === undefined || now - entry.usedAt > USED_STAMP_EVERY_MS) entry.usedAt = now; // served to a sync: in use
  return entry.track ?? undefined;
}

/** Asks Spotify about a track now and records the answer. */
async function fetchTrack(ctx: TrackCtx, id: string): Promise<SpotifyTrack | undefined> {
  const [t] = await ctx.spotify.getTracks([id]);
  ctx.trackCache.set(id, { track: t ?? null, checkedAt: stamp(ctx) });
  return t;
}

const isClean = (t: SpotifyTrack | undefined): t is SpotifyTrack => t !== undefined && t.explicit === false;

function findRows(db: Db, songId: string, arrangementId: string | null): { arr: Row | undefined; song: Row | undefined } {
  const get = (arr: string) =>
    db
      .select()
      .from(songMatches)
      .where(and(eq(songMatches.pcoSongId, songId), eq(songMatches.pcoArrangementId, arr)))
      .get();
  return { arr: arrangementId ? get(arrangementId) : undefined, song: get('') };
}

function parseTracks(json: string | null): SpotifyTrack[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as SpotifyTrack[]).filter((t) => t.explicit === false) : [];
  } catch {
    return [];
  }
}

function writeRow(db: Db, key: { songId: string; arrangementId: string }, values: Partial<Row> & { source: MatchSource }): void {
  const now = new Date();
  const set = { ...values, updatedAt: now };
  db.insert(songMatches)
    .values({ id: crypto.randomUUID(), pcoSongId: key.songId, pcoArrangementId: key.arrangementId, ...set })
    .onConflictDoUpdate({ target: [songMatches.pcoSongId, songMatches.pcoArrangementId], set })
    .run();
}

function clearReview(db: Db, row: Row | undefined): void {
  if (row?.needsReview) {
    db.update(songMatches).set({ needsReview: false, reviewReason: null, updatedAt: new Date() }).where(eq(songMatches.id, row.id)).run();
  }
}

/** Searches Spotify for the song (stopping early on a confident match) and ranks what it finds. */
async function searchRank(ctx: ResolveCtx, song: PlanSong, hints: string[]): Promise<ReturnType<typeof rankCandidates>> {
  const threshold = ctx.settings.get('matchThreshold');
  const opts = { threshold, margin: ctx.settings.get('closeCallMargin'), keep: KEEP };
  const merged = new Map<string, SpotifyTrack>();
  let rank = rankCandidates(song, [], hints, opts);
  for (const query of searchQueries(song, hints)) {
    for (const t of await ctx.spotify.search(query, 10)) {
      ctx.trackCache.set(t.id, { track: t, checkedAt: stamp(ctx) });
      if (!merged.has(t.id)) merged.set(t.id, t);
    }
    rank = rankCandidates(song, [...merged.values()], hints, opts);
    if (rank.needsReview === null && (rank.ranked[0]?.score ?? 0) >= threshold) break;
  }
  return rank;
}

/** The newest manual choice made for another arrangement of the same song, if it is still a clean track. */
async function otherArrangementChoice(ctx: ResolveCtx, song: PlanSong): Promise<SpotifyTrack | null> {
  const [row] = ctx.db
    .select()
    .from(songMatches)
    .where(
      and(
        eq(songMatches.pcoSongId, song.songId),
        eq(songMatches.source, 'manual'),
        isNotNull(songMatches.spotifyTrackId),
        ne(songMatches.pcoArrangementId, ''),
        ne(songMatches.pcoArrangementId, song.arrangementId ?? ''),
      ),
    )
    .orderBy(desc(songMatches.updatedAt), desc(sql`rowid`))
    .limit(1)
    .all();
  if (!row) return null;
  const t = await getTrack(ctx, row.spotifyTrackId!);
  return isClean(t) ? t : null;
}

export async function resolveSong(ctx: ResolveCtx, song: PlanSong): Promise<Resolved> {
  const { db } = ctx;
  const arrKey = song.arrangementId ?? '';
  const rows = findRows(db, song.songId, song.arrangementId);
  const linkId = pcoSpotifyTrackId(song);
  let pending: ReviewReason | null = null;
  let hints: string[] | null = null;

  // 1. Manual choice (arrangement first, then song-level).
  const manual = [rows.arr, rows.song].find((r) => r?.source === 'manual' && r.spotifyTrackId);
  if (manual) {
    const changed = linkId !== null && linkId !== (manual.pcoLinkAtChoice ?? null);
    if (changed) {
      const linkTrack = await getTrack(ctx, linkId);
      if (isClean(linkTrack)) {
        const chosen = await getTrack(ctx, manual.spotifyTrackId!);
        const candidates = [linkTrack, ...(isClean(chosen) ? [chosen] : [])];
        db.update(songMatches)
          .set({
            needsReview: true,
            reviewReason: 'pco_link_changed',
            candidatesJson: JSON.stringify(candidates),
            songSnapshotJson: JSON.stringify(song),
            updatedAt: new Date(),
          })
          .where(eq(songMatches.id, manual.id))
          .run();
        return { track: linkTrack, source: 'pco_link', needsReview: 'pco_link_changed' };
      }
      if (linkTrack) pending = 'explicit';
    }
    const t = await getTrack(ctx, manual.spotifyTrackId!);
    if (isClean(t)) {
      if (!changed) clearReview(db, manual);
      return { track: t, source: 'manual', needsReview: pending };
    }
    pending = 'explicit';
    // Auto writes never touch a manual row, so flag the manual row itself for review.
    db.update(songMatches)
      .set({ needsReview: true, reviewReason: 'explicit', songSnapshotJson: JSON.stringify(song), updatedAt: new Date() })
      .where(eq(songMatches.id, manual.id))
      .run();
  }

  // 2. Spotify link in PCO.
  if (linkId) {
    const t = await getTrack(ctx, linkId);
    if (isClean(t)) {
      clearReview(db, rows.arr?.source === 'auto' ? rows.arr : rows.song?.source === 'auto' ? rows.song : undefined);
      return { track: t, source: 'pco_link', needsReview: pending };
    }
    if (t) pending = 'explicit';
  }

  // Suggestion: a choice made for another arrangement of this song (only where this one would be auto-matched).
  if (song.arrangementId && !manual && rows.arr?.source !== 'manual') {
    const suggested = await otherArrangementChoice(ctx, song);
    if (suggested) {
      const prior = [rows.arr, rows.song].find((r) => r?.source === 'auto');
      let others = parseTracks(prior?.candidatesJson ?? null);
      if (!prior) {
        hints = await fetchHintTitles(song.links, ctx.fetch);
        others = (await searchRank(ctx, song, hints)).ranked.map((r) => r.track);
      }
      const candidates = [suggested, ...others.filter((t) => t.id !== suggested.id)].slice(0, KEEP);
      writeRow(db, { songId: song.songId, arrangementId: arrKey }, {
        source: 'auto',
        spotifyTrackId: suggested.id,
        confidence: null,
        needsReview: true,
        reviewReason: 'other_arrangement',
        candidatesJson: JSON.stringify(candidates),
        songSnapshotJson: snapshotOf(song),
        updatedBy: 'system',
      });
      return { track: suggested, source: 'auto', needsReview: 'other_arrangement' };
    }
  }

  // 3. Previous automatic choice.
  const auto = [rows.arr, rows.song].find((r) => r?.source === 'auto' && r.spotifyTrackId);
  if (auto && !auto.needsReview) {
    const t = await getTrack(ctx, auto.spotifyTrackId!);
    if (isClean(t)) return { track: t, source: 'auto', needsReview: pending };
    if (t) pending = 'explicit';
  } else if (auto) {
    // In review: re-score the stored candidates (no search) with the current matcher.
    hints = await fetchHintTitles(song.links, ctx.fetch);
    const opts = { threshold: ctx.settings.get('matchThreshold'), margin: ctx.settings.get('closeCallMargin'), keep: KEEP };
    const rank = rankCandidates(song, parseTracks(auto.candidatesJson), hints, opts);
    const top = rank.ranked[0];
    if (top && rank.needsReview === null && top.score >= opts.threshold) {
      // The stored copy may be stale: use the track as last checked (never explicit).
      const fresh = await getTrack(ctx, top.track.id);
      if (isClean(fresh)) {
        db.update(songMatches)
          .set({
            spotifyTrackId: fresh.id,
            confidence: top.score,
            needsReview: false,
            reviewReason: null,
            songSnapshotJson: snapshotOf(song),
            updatedAt: new Date(),
          })
          .where(eq(songMatches.id, auto.id))
          .run();
        return { track: fresh, source: 'auto', needsReview: pending };
      }
      if (fresh) pending = 'explicit';
    }
    if (snapshotCurrent(auto.songSnapshotJson, song)) {
      // Nothing changed since this row was last searched: keep its candidates and track as they are.
      const t = await getTrack(ctx, auto.spotifyTrackId!);
      if (isClean(t)) return { track: t, source: 'auto', needsReview: auto.reviewReason ?? pending };
      if (t) pending = 'explicit';
    }
  }

  // 4. Search. A song that found nothing last time is searched again only when it changed (or the matcher did).
  const noMatch = [rows.arr, rows.song].find((r) => r?.source === 'auto' && !r.spotifyTrackId && r.reviewReason === 'no_match');
  if (!pending && noMatch && snapshotCurrent(noMatch.songSnapshotJson, song)) {
    return { track: null, source: 'auto', needsReview: 'no_match' };
  }
  hints ??= await fetchHintTitles(song.links, ctx.fetch);
  const rank = await searchRank(ctx, song, hints);
  const top = rank.ranked[0];
  const reason: ReviewReason | null = top ? (rank.needsReview ?? pending) : (pending ?? 'no_match');
  const existing = arrKey ? rows.arr : rows.song;
  if (existing?.source !== 'manual') {
    writeRow(db, { songId: song.songId, arrangementId: arrKey }, {
      source: 'auto',
      spotifyTrackId: top?.track.id ?? null,
      confidence: top?.score ?? null,
      needsReview: reason !== null,
      reviewReason: reason,
      candidatesJson: JSON.stringify(rank.ranked.map((r) => r.track)),
      songSnapshotJson: snapshotOf(song),
      updatedBy: 'system',
    });
  }
  // 5. No match leaves track null.
  return { track: top?.track ?? null, source: 'auto', needsReview: reason };
}

/** Stores a manual choice. `currentLinkTrackId` is the song's current PCO Spotify link (normalised id), if any. */
export async function chooseMatch(
  ctx: { db: Db; spotify: SpotifyClient; trackCache?: TrackCache; now?: () => Date },
  actor: Actor,
  songId: string,
  arrangementId: string | null,
  trackId: string,
  currentLinkTrackId: string | null = null,
): Promise<void> {
  const id = parseSpotifyTrackId(trackId) ?? trackId.trim();
  // A person's click always checks Spotify now, whatever the cache holds, and refreshes the cache with the answer.
  const track = await fetchTrack({ spotify: ctx.spotify, trackCache: ctx.trackCache ?? new Map(), ...(ctx.now ? { now: ctx.now } : {}) }, id);
  if (!track) throw new TrackNotFoundError(id);
  if (!isClean(track)) throw new ExplicitTrackError(id);
  const key = { songId, arrangementId: arrangementId ?? '' };
  const before = findRows(ctx.db, songId, arrangementId);
  const prev = arrangementId ? before.arr : before.song;
  writeRow(ctx.db, key, {
    source: 'manual',
    spotifyTrackId: track.id,
    confidence: null,
    needsReview: false,
    reviewReason: null,
    pcoLinkAtChoice: currentLinkTrackId,
    updatedBy: actor.kind === 'user' ? actor.userId : actor.kind === 'api_key' ? actor.keyId : 'system',
  });
  audit(ctx.db, {
    actor,
    action: 'match.chosen',
    targetType: 'song_match',
    targetId: `${songId}:${key.arrangementId}`,
    before: prev ? { trackId: prev.spotifyTrackId, source: prev.source } : null,
    after: { trackId: track.id, source: 'manual' },
  });
}

type SongKey = { songId: string; arrangementId: string | null };

/** For each enabled, non-frozen mapping: the PCO songs its latest sync run built the desired list from. */
function latestSongsByMapping(db: Db): { mappingId: string; name: string; songs: SongKey[] }[] {
  const out: { mappingId: string; name: string; songs: SongKey[] }[] = [];
  const active = db
    .select({ id: mappings.id, name: mappings.name })
    .from(mappings)
    .where(and(eq(mappings.enabled, true), ne(mappings.state, 'frozen')))
    .orderBy(mappings.name, mappings.id)
    .all();
  for (const m of active) {
    const latest = db
      .select({ songsJson: syncRunItems.songsJson })
      .from(syncRunItems)
      .where(and(eq(syncRunItems.mappingId, m.id), isNotNull(syncRunItems.songsJson)))
      .orderBy(desc(syncRunItems.startedAt), desc(sql`rowid`))
      .limit(1)
      .get();
    if (!latest?.songsJson) continue;
    try {
      const songs = JSON.parse(latest.songsJson) as unknown;
      if (Array.isArray(songs)) out.push({ mappingId: m.id, name: m.name, songs: songs as SongKey[] });
    } catch {
      // unreadable history: not shown as used
    }
  }
  return out;
}

/** True if a match row (song-level when `arrangementKey` is '') covers this song key. */
const covers = (k: SongKey, songId: string, arrangementKey: string): boolean =>
  k.songId === songId && (arrangementKey === '' || k.arrangementId === arrangementKey);

/** Enabled, non-frozen mappings whose latest sync used the song (a song-level key '' matches any arrangement). */
export function mappingsUsingSong(db: Db, songId: string, arrangementId: string | null): { mappingId: string; name: string }[] {
  const arrKey = arrangementId ?? '';
  return latestSongsByMapping(db)
    .filter((u) => u.songs.some((k) => covers(k, songId, arrKey)))
    .map((u) => ({ mappingId: u.mappingId, name: u.name }));
}

/** Name of the arrangement whose manual choice a review row suggests (null when unknown). */
function suggestionSource(db: Db, r: Row): string | null {
  if (!r.spotifyTrackId) return null;
  const from = db
    .select()
    .from(songMatches)
    .where(
      and(
        eq(songMatches.pcoSongId, r.pcoSongId),
        eq(songMatches.source, 'manual'),
        eq(songMatches.spotifyTrackId, r.spotifyTrackId),
        ne(songMatches.pcoArrangementId, ''),
        ne(songMatches.pcoArrangementId, r.pcoArrangementId),
      ),
    )
    .orderBy(desc(songMatches.updatedAt), desc(sql`rowid`))
    .limit(1)
    .get();
  if (!from?.songSnapshotJson) return null;
  try {
    const name = (JSON.parse(from.songSnapshotJson) as Partial<PlanSong>).arrangementName;
    return typeof name === 'string' && name.trim() ? name : null;
  } catch {
    return null;
  }
}

export function listNeedsReview(db: Db): ReviewItem[] {
  const out: ReviewItem[] = [];
  const used = latestSongsByMapping(db);
  for (const r of db.select().from(songMatches).where(eq(songMatches.needsReview, true)).all()) {
    if (!r.reviewReason || !r.songSnapshotJson) continue;
    let song: PlanSong;
    try {
      song = JSON.parse(r.songSnapshotJson) as PlanSong;
    } catch {
      continue;
    }
    const candidates = parseTracks(r.candidatesJson);
    const other = r.reviewReason === 'other_arrangement' ? suggestionSource(db, r) : undefined;
    out.push({
      songId: r.pcoSongId,
      arrangementId: r.pcoArrangementId === '' ? null : r.pcoArrangementId,
      song,
      current: candidates.find((t) => t.id === r.spotifyTrackId) ?? null,
      candidates,
      reason: r.reviewReason,
      // A song-level row (no arrangement) is used by any arrangement of the song.
      usedBy: used
        .filter((u) => u.songs.some((k) => covers(k, r.pcoSongId, r.pcoArrangementId)))
        .map((u) => ({ mappingId: u.mappingId, name: u.name })),
      ...(other !== undefined ? { otherArrangementName: other } : {}),
    });
  }
  return out;
}
