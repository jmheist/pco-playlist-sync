import { and, eq } from 'drizzle-orm';
import { mappingPlanChoice, mappings } from '../db/schema.js';
import { resolveSong, type ResolveCtx, type Resolved } from '../matching/resolve.js';
import { planIdsOf, skipInputFor } from '../mappings/planIds.js';
import { withoutSkipped } from '../../shared/planSkip.js';
import type { PcoClient } from '../pco/client.js';
import { PcoHttpError } from '../pco/http.js';
import { decidePlansPlaylist, type PlanPlaylistDecision } from '../planning/planPlaylist.js';
import { decideSetlist, localDay, type SetlistDecision } from '../planning/setlist.js';
import { orderSongbookTracks, songbookPlans, songbookRange } from '../planning/songbook.js';
import type { AttentionReason, PlanRef, PlanSong, PlanSummary, SpotifyTrack, SyncedSong, WaitingPlanRef } from '../../shared/types.js';

export type SyncCtx = ResolveCtx & {
  pco: PcoClient;
  now: () => Date;
  /** Stores the track cache at the end of a run (absent: the cache lives for this ctx only). */
  saveTracks?: () => void;
  /** Test seam for the pause between overnight track checks. */
  sleep?: (ms: number) => Promise<void>;
  /** One-line progress messages (none unless given; the app passes its warn channel). */
  log?: (message: string) => void;
};
export type MappingRow = typeof mappings.$inferSelect;

export interface SongKey {
  songId: string;
  arrangementId: string | null;
}

export type DesiredDecision = SetlistDecision | PlanPlaylistDecision | { kind: 'songbook' };

export type Desired =
  | {
      decision: DesiredDecision;
      planIds: string[];
      tracks: SpotifyTrack[];
      /** PCO songs the list was built from, matched or not, with what each resolved to. */
      songs: SyncedSong[];
      /** Setlists and plan playlists: the one plan the tracks come from (fills the name's placeholders). */
      plan?: PlanRef;
      /** Plans playlists with 2 or more plans: the local day of the last found plan (the end of the name's date range). */
      planEndDate?: string;
      /** Plans playlists: how many of the chosen plans no longer exist in Planning Center. */
      missingPlanCount?: number;
      /** Setlists: the tracks are a past plan's, played while this next plan has no songs yet (still waiting). */
      waitingFor?: WaitingPlanRef;
    }
  | {
      keep: AttentionReason;
      candidatePlanIds?: string[];
      waitingForPlanId?: string;
      /** waiting_for_songs: the plan waited on (and the past plan the playlist is showing, if any). */
      attentionPlan?: WaitingPlanRef;
      /** choose_plan: the same-day plans to choose between. */
      candidatePlans?: PlanRef[];
      /** The setlist pin has ended and must be cleared even though the playlist is kept. */
      releasePin?: true;
      /** Songs of the plan being waited on, when it has songs that did not resolve (for "used by"). */
      songs?: SyncedSong[];
    };

type KeepDesired = Extract<Desired, { keep: AttentionReason }>;

const DAY_MS = 24 * 60 * 60 * 1000;
const SETLIST_AHEAD_MS = 90 * DAY_MS;
/**
 * How far back a setlist looks for a past plan to play while the next plan has no songs: the recent weeks first, the
 * longer window only when they have none (each listed plan costs two Planning Center requests, on every sync while
 * waiting).
 */
const SETLIST_BACK_NEAR_MS = 21 * DAY_MS;
const SETLIST_BACK_MS = 90 * DAY_MS;
/** At most this many recent past plans are resolved looking for one with clean tracks. */
const PAST_PLANS_TRIED = 3;

type Resolver = (song: PlanSong) => Promise<Resolved>;

/** One resolution per song/arrangement per desired list (songbooks repeat songs across plans). */
function memoResolver(ctx: ResolveCtx): Resolver {
  const memo = new Map<string, Promise<Resolved>>();
  return (song) => {
    const key = `${song.songId}:${song.arrangementId ?? ''}`;
    let p = memo.get(key);
    if (!p) memo.set(key, (p = resolveSong(ctx, song)));
    return p;
  };
}

/** Resolves a plan's songs in plan order, repeats kept; unmatched songs give a null track. */
async function resolvePlan(
  ctx: SyncCtx,
  resolve: Resolver,
  serviceTypeId: string,
  planId: string,
): Promise<{ songs: PlanSong[]; resolved: Resolved[]; tracks: (SpotifyTrack | null)[] }> {
  const songs = await ctx.pco.getPlanSongs(serviceTypeId, planId);
  const resolved: Resolved[] = [];
  for (const s of songs) resolved.push(await resolve(s)); // sequential: bounded Spotify load
  return { songs, resolved, tracks: resolved.map((r) => r.track) };
}

/** What the sync resolved a song to, for the record (the track is never explicit: resolveSong only returns clean ones). */
function synced(song: PlanSong, r: Resolved): SyncedSong {
  const t = r.track && r.track.explicit === false ? r.track : null;
  return {
    songId: song.songId,
    arrangementId: song.arrangementId,
    title: song.title,
    author: song.author,
    trackId: t?.id ?? null,
    source: r.source,
    reviewReason: r.needsReview,
    track: t ? { id: t.id, name: t.name, artists: t.artists } : null,
  };
}

const syncedAll = (songs: PlanSong[], resolved: Resolved[]): SyncedSong[] => songs.map((s, i) => synced(s, resolved[i]!));

/** A plan as shown to admins: its local day in the org time zone and first service start. */
export function planRef(p: PlanSummary, timeZone: string): PlanRef {
  return { id: p.id, title: p.title, date: localDay(p.firstTimeStart, timeZone), time: p.firstTimeStart.toISOString() };
}
const present = (ts: (SpotifyTrack | null)[]): SpotifyTrack[] => ts.filter((t): t is SpotifyTrack => t !== null);

/**
 * Setlists and plan playlists never go empty: a plan with no songs, or none that resolve to a clean track,
 * keeps the playlist (and current plan) as it is until at least one track resolves.
 */
function waitForTracks(plan: PlanRef, songs: SyncedSong[], releasePin: boolean): Desired {
  return {
    keep: 'waiting_for_songs',
    waitingForPlanId: plan.id,
    attentionPlan: plan,
    ...(releasePin ? { releasePin: true as const } : {}),
    ...(songs.length ? { songs } : {}),
  };
}

function requireServiceType(m: MappingRow): string {
  if (!m.serviceTypeId) throw new Error(`Mapping ${m.id} has no service type`);
  return m.serviceTypeId;
}

/**
 * While a setlist's next plan has no songs, it plays the songs of the most recent past plan (not skipped, ended within
 * the look-back) that has at least one clean track. Already showing that plan: keep, with no Spotify calls. None:
 * keep the playlist as it is. Either way the mapping still waits on the next plan. Past plans are only listed here,
 * while waiting (each listed plan costs Planning Center requests).
 */
async function lastPastPlan(
  ctx: SyncCtx,
  m: MappingRow,
  st: string,
  waiting: PlanRef,
  keep: KeepDesired,
  releasePin: boolean,
): Promise<Desired> {
  const now = ctx.now();
  const nowMs = now.getTime();
  const timeZone = ctx.settings.get('orgTimeZone');
  const skip = skipInputFor(ctx, m);
  const pastWithSongs = async (backMs: number) =>
    withoutSkipped(await ctx.pco.listPlans(st, { from: new Date(nowMs - backMs), to: now }), skip)
      .filter((p) => p.lastTimeEnd.getTime() <= nowMs && p.songCount > 0)
      .sort((a, b) => b.firstTimeStart.getTime() - a.firstTimeStart.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  let found = await pastWithSongs(SETLIST_BACK_NEAR_MS);
  if (found.length === 0) found = await pastWithSongs(SETLIST_BACK_MS);
  const past = found.slice(0, PAST_PLANS_TRIED);
  const resolve = memoResolver(ctx);
  for (const p of past) {
    const showing = planRef(p, timeZone);
    if (p.id === m.currentPlanId) return { ...keep, attentionPlan: { ...waiting, showing } };
    const r = await resolvePlan(ctx, resolve, st, p.id);
    const tracks = present(r.tracks);
    if (tracks.length === 0) continue;
    return {
      decision: { kind: 'use', planId: p.id, releasePin },
      planIds: [p.id],
      tracks,
      songs: syncedAll(r.songs, r.resolved),
      plan: showing,
      waitingFor: { ...waiting, showing },
    };
  }
  return keep;
}

async function setlist(ctx: SyncCtx, m: MappingRow): Promise<Desired> {
  const st = requireServiceType(m);
  const now = ctx.now();
  const timeZone = ctx.settings.get('orgTimeZone');
  const listed = await ctx.pco.listPlans(st, {
    from: new Date(now.getTime() - DAY_MS),
    to: new Date(now.getTime() + SETLIST_AHEAD_MS),
  });
  const plans = withoutSkipped(listed, skipInputFor(ctx, m));
  // The admin's duplicate choice is stored per local day; look up the day of the earliest upcoming plan.
  const earliest = plans
    .filter((p) => p.lastTimeEnd.getTime() > now.getTime())
    .sort((a, b) => a.firstTimeStart.getTime() - b.firstTimeStart.getTime())[0];
  const choice = earliest
    ? ctx.db
        .select()
        .from(mappingPlanChoice)
        .where(and(eq(mappingPlanChoice.mappingId, m.id), eq(mappingPlanChoice.planDate, localDay(earliest.firstTimeStart, timeZone))))
        .get()
    : undefined;

  const decision = decideSetlist({
    plans,
    now,
    timeZone,
    pinnedPlanId: m.pinnedPlanId,
    chosenPlanIdForDuplicates: choice && plans.some((p) => p.id === choice.chosenPlanId) ? choice.chosenPlanId : null,
    currentPlanId: m.currentPlanId,
  });
  const byId = new Map(plans.map((p) => [p.id, p]));
  const ref = (id: string): PlanRef => {
    const p = byId.get(id);
    return p ? planRef(p, timeZone) : { id, title: null, date: '', time: '' };
  };
  if (decision.kind === 'keep') {
    const keep: KeepDesired = {
      keep: decision.reason,
      ...(decision.reason === 'choose_plan'
        ? { candidatePlanIds: decision.candidatePlanIds, candidatePlans: decision.candidatePlanIds.map(ref) }
        : {}),
      ...(decision.reason === 'waiting_for_songs'
        ? { waitingForPlanId: decision.waitingForPlanId, attentionPlan: ref(decision.waitingForPlanId) }
        : {}),
      ...(decision.releasePin ? { releasePin: true as const } : {}),
    };
    if (decision.reason === 'waiting_for_songs') {
      return await lastPastPlan(ctx, m, st, ref(decision.waitingForPlanId), keep, decision.releasePin === true);
    }
    return keep;
  }
  const { songs, resolved, tracks } = await resolvePlan(ctx, memoResolver(ctx), st, decision.planId);
  const found = present(tracks);
  if (found.length === 0) {
    return waitForTracks(ref(decision.planId), syncedAll(songs, resolved), decision.releasePin);
  }
  return { decision, planIds: [decision.planId], tracks: found, songs: syncedAll(songs, resolved), plan: ref(decision.planId) };
}

async function planPlaylist(ctx: SyncCtx, m: MappingRow): Promise<Desired> {
  const st = requireServiceType(m);
  const ids = planIdsOf(m);
  if (ids.length === 0) throw new Error(`Plan mapping ${m.id} has no plan`);
  const fetched = await Promise.all(
    ids.map(async (id) => {
      try {
        return await ctx.pco.getPlan(st, id);
      } catch (e) {
        if (e instanceof PcoHttpError && e.status === 404) return null; // deleted in Planning Center
        throw e;
      }
    }),
  );
  const plans = fetched
    .filter((p): p is PlanSummary => p !== null)
    .sort((a, b) => a.firstTimeStart.getTime() - b.firstTimeStart.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (plans.length === 0) throw new Error("None of this playlist's plans are in Planning Center any more.");
  const missingPlanCount = ids.length - plans.length;
  const planIds = plans.map((p) => p.id);
  const first = plans[0]!;
  const decision = decidePlansPlaylist(plans, ctx.now());
  const ref = planRef(first, ctx.settings.get('orgTimeZone'));
  if (decision.kind === 'keep_empty') return { keep: 'waiting_for_songs', waitingForPlanId: first.id, attentionPlan: ref };
  if (decision.kind === 'freeze') return { decision, planIds, tracks: [], songs: [], ...(missingPlanCount ? { missingPlanCount } : {}) };
  const resolve = memoResolver(ctx);
  const allSongs: SyncedSong[] = [];
  const allTracks: SpotifyTrack[] = [];
  for (const p of plans) {
    const r = await resolvePlan(ctx, resolve, st, p.id);
    allSongs.push(...syncedAll(r.songs, r.resolved));
    allTracks.push(...present(r.tracks));
  }
  if (allTracks.length === 0) return waitForTracks(ref, allSongs, false);
  const planEndDate = plans.length >= 2 ? planRef(plans[plans.length - 1]!, ctx.settings.get('orgTimeZone')).date : undefined;
  return { decision, planIds, tracks: allTracks, songs: allSongs, plan: ref, ...(planEndDate ? { planEndDate } : {}), ...(missingPlanCount ? { missingPlanCount } : {}) };
}

async function songbook(ctx: SyncCtx, m: MappingRow): Promise<Desired> {
  const st = requireServiceType(m);
  const now = ctx.now();
  const plans = await ctx.pco.listPlans(st, songbookRange(now, m.windowWeeksBack, m.windowWeeksAhead));
  const ordered = withoutSkipped(songbookPlans(plans, now, m.windowWeeksBack, m.windowWeeksAhead), skipInputFor(ctx, m));
  const resolve = memoResolver(ctx);
  const byId = new Map<string, SpotifyTrack>();
  const perPlan: { planId: string; trackIds: (string | null)[] }[] = [];
  const songs: SyncedSong[] = [];
  const seenSongs = new Set<string>();
  for (const p of ordered) {
    const r = await resolvePlan(ctx, resolve, st, p.id);
    for (const t of present(r.tracks)) byId.set(t.id, t);
    perPlan.push({ planId: p.id, trackIds: r.tracks.map((t) => t?.id ?? null) });
    for (const k of syncedAll(r.songs, r.resolved)) {
      const sk = `${k.songId}:${k.arrangementId ?? ''}`;
      if (!seenSongs.has(sk)) {
        seenSongs.add(sk);
        songs.push(k);
      }
    }
  }
  const tracks = orderSongbookTracks(perPlan).map((id) => byId.get(id)!);
  return { decision: { kind: 'songbook' }, planIds: ordered.map((p) => p.id), tracks, songs };
}

/** The ordered track list a mapping should have now, or the reason to keep the playlist as it is. */
export function desiredForMapping(ctx: SyncCtx, mapping: MappingRow): Promise<Desired> {
  switch (mapping.type) {
    case 'setlist':
      return setlist(ctx, mapping);
    case 'plan':
      return planPlaylist(ctx, mapping);
    case 'songbook':
      return songbook(ctx, mapping);
  }
}
