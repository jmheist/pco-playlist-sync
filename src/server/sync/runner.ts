import { and, asc, eq, ne } from 'drizzle-orm';
import { audit, type Actor } from '../audit/audit.js';
import { mappings, syncRunItems, syncRuns } from '../db/schema.js';
import { PcoAuthError, PcoVersionUnsupportedError } from '../pco/http.js';
import { SpotifyAuthBrokenError } from '../spotify/auth.js';
import type { AttentionReason, MappingState, SyncedSong } from '../../shared/types.js';
import { renderName } from '../../shared/playlistName.js';
import type { ErrorKind } from '../../shared/report.js';
import { renderDescription } from '../../shared/playlistDescription.js';
import { applyPlaylist, PlaylistMissingError } from './apply.js';
import { errorKind } from './errorKind.js';
import { desiredForMapping, type MappingRow, type SyncCtx } from './desired.js';
import { refreshTracksIfDue } from './trackRefresh.js';

export type { SyncCtx } from './desired.js';

export type SyncTrigger = 'schedule' | 'manual' | 'api';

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

export interface SyncRunSummary {
  runId: string;
  trigger: SyncTrigger;
  status: 'ok' | 'partial' | 'error';
  startedAt: Date;
  finishedAt: Date;
  results: MappingResult[];
  /** Why the run stopped early (connection-wide failure), if it did. */
  error?: string;
}

/** A failure that affects every mapping: stop the run and mark them all. */
type Fatal = { reason: AttentionReason; message: string };

// ---- Mutex: every sync (all or one mapping) runs one at a time, in call order. ----
let tail: Promise<unknown> = Promise.resolve();
let runningAll: Promise<SyncRunSummary> | null = null;

/** Resolves once every queued or running sync has finished (used before closing the DB for a restore). */
export function syncIdle(): Promise<void> {
  return tail.then(() => undefined);
}

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = tail.then(fn);
  tail = p.catch(() => undefined);
  return p;
}

const SYSTEM: Actor = { kind: 'system' };
/** The attention plan / candidate plans only describe the reason they were stored with. */
const NO_PLANS = { attentionPlanJson: null, candidatePlansJson: null };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const actorId = (a: Actor) => (a.kind === 'user' ? a.userId : a.kind === 'api_key' ? a.keyId : null);

function setMapping(ctx: SyncCtx, id: string, values: Partial<typeof mappings.$inferInsert>): void {
  ctx.db.update(mappings).set({ ...values, updatedAt: ctx.now() }).where(eq(mappings.id, id)).run();
}

function releasePin(ctx: SyncCtx, m: MappingRow): void {
  if (m.pinnedPlanId === null) return;
  setMapping(ctx, m.id, { pinnedPlanId: null });
  audit(ctx.db, {
    actor: SYSTEM,
    action: 'mapping.pinned',
    targetType: 'mapping',
    targetId: m.id,
    before: { pinnedPlanId: m.pinnedPlanId },
    after: { pinnedPlanId: null },
  });
}

function recordItem(
  ctx: SyncCtx,
  runId: string,
  m: MappingRow,
  startedAt: Date,
  v: { result: MappingResult['result']; added?: string[]; removed?: string[]; songs?: SyncedSong[]; error?: string; errorKind?: ErrorKind },
): void {
  ctx.db
    .insert(syncRunItems)
    .values({
      id: crypto.randomUUID(),
      runId,
      mappingId: m.id,
      result: v.result,
      addedJson: JSON.stringify(v.added ?? []),
      removedJson: JSON.stringify(v.removed ?? []),
      songsJson: v.songs === undefined ? null : JSON.stringify(v.songs),
      error: v.error ?? null,
      errorKind: v.errorKind ?? null,
      startedAt,
      finishedAt: ctx.now(),
    })
    .run();
}

/** Syncs one mapping inside a run. Never throws for sync failures; connection-wide ones come back as `fatal`. */
async function runOne(
  ctx: SyncCtx,
  runId: string,
  m: MappingRow,
  actor: Actor,
): Promise<{ result: MappingResult; fatal?: Fatal }> {
  const startedAt = ctx.now();
  const base = { mappingId: m.id, name: m.name, added: [] as string[], removed: [] as string[] };
  try {
    const d = await desiredForMapping(ctx, m);

    if ('keep' in d) {
      if (d.releasePin) releasePin(ctx, m);
      setMapping(ctx, m.id, {
        state: 'needs_attention',
        attentionReason: d.keep,
        attentionPlanJson: d.attentionPlan ? JSON.stringify(d.attentionPlan) : null,
        candidatePlansJson: d.candidatePlans ? JSON.stringify(d.candidatePlans) : null,
        lastSyncedAt: ctx.now(),
      });
      recordItem(ctx, runId, m, startedAt, { result: 'skipped', ...(d.songs ? { songs: d.songs } : {}) });
      return {
        result: {
          ...base,
          result: 'skipped',
          state: 'needs_attention',
          attentionReason: d.keep,
          ...(d.candidatePlanIds ? { candidatePlanIds: d.candidatePlanIds } : {}),
          ...(d.waitingForPlanId ? { waitingForPlanId: d.waitingForPlanId } : {}),
        },
      };
    }

    if (d.decision.kind === 'freeze') {
      setMapping(ctx, m.id, { state: 'frozen', attentionReason: null, ...NO_PLANS, lastSyncedAt: ctx.now() });
      recordItem(ctx, runId, m, startedAt, { result: 'skipped' });
      return { result: { ...base, result: 'skipped', state: 'frozen', attentionReason: null } };
    }
    if (d.decision.kind === 'use' && d.decision.releasePin) releasePin(ctx, m);

    const applied = await applyPlaylist(ctx.spotify, m.spotifyPlaylistId, d.tracks, { fillDefaultDescription: !m.descriptionTemplate });
    // A name template follows the plan these tracks came from. Spotify is only told when the name actually changes.
    let name = m.name;
    if (m.nameTemplate && d.plan?.date) {
      const wanted = renderName(m.nameTemplate, { ...d.plan, endDate: d.planEndDate });
      if (wanted !== m.name) {
        await ctx.spotify.updatePlaylistDetails(m.spotifyPlaylistId, { name: wanted });
        name = wanted;
        audit(ctx.db, {
          actor,
          action: 'playlist.renamed',
          targetType: 'mapping',
          targetId: m.id,
          before: { name: m.name },
          after: { name: wanted, planId: d.plan.id, nameTemplate: m.nameTemplate },
        });
      }
    }
    // A description template follows the same plan. Spotify is only told when the text differs from what we last wrote;
    // a failure here is a warning, never a failed sync.
    let descriptionLastSet = m.descriptionLastSet;
    if (m.descriptionTemplate && (m.type === 'songbook' || d.plan?.date)) {
      const wanted = renderDescription(m.descriptionTemplate, m.type === 'songbook' || !d.plan?.date ? null : { ...d.plan, endDate: d.planEndDate });
      if (wanted !== m.descriptionLastSet) {
        try {
          await ctx.spotify.updatePlaylistDetails(m.spotifyPlaylistId, { description: wanted });
          descriptionLastSet = wanted;
          audit(ctx.db, {
            actor,
            action: 'playlist.description_set',
            targetType: 'mapping',
            targetId: m.id,
            before: { description: m.descriptionLastSet },
            after: { description: wanted, planId: d.plan?.id ?? null, descriptionTemplate: m.descriptionTemplate },
          });
        } catch (e) {
          console.warn(`Could not set the description on Spotify playlist ${m.spotifyPlaylistId}`, e);
        }
      }
    }
    const result = applied.changed || name !== m.name ? 'updated' : 'unchanged';
    // A setlist playing a past plan's songs is still waiting on its next plan.
    const waiting = d.waitingFor;
    const state = waiting ? 'needs_attention' : 'ok';
    const attentionReason = waiting ? 'waiting_for_songs' : null;
    setMapping(ctx, m.id, {
      name,
      ...(descriptionLastSet !== m.descriptionLastSet ? { descriptionLastSet } : {}),
      state,
      attentionReason,
      ...NO_PLANS,
      ...(waiting ? { attentionPlanJson: JSON.stringify(waiting) } : {}),
      currentPlanId: m.type === 'songbook' ? null : (d.planIds[0] ?? null),
      lastSyncedAt: ctx.now(),
      lastTrackCount: d.tracks.length, // the playlist is now exactly these (also on a no-op apply)
    });
    recordItem(ctx, runId, m, startedAt, { result, added: applied.added, removed: applied.removed, songs: d.songs });
    if (applied.changed) {
      audit(ctx.db, {
        actor,
        action: 'playlist.changed',
        targetType: 'mapping',
        targetId: m.id,
        after: { playlistId: m.spotifyPlaylistId, planIds: d.planIds, added: applied.added, removed: applied.removed },
      });
    }
    return {
      result: {
        ...base,
        name,
        result,
        state,
        attentionReason,
        ...(waiting ? { waitingForPlanId: waiting.id } : {}),
        added: applied.added,
        removed: applied.removed,
      },
    };
  } catch (e) {
    const fatal: Fatal | undefined =
      e instanceof SpotifyAuthBrokenError
        ? { reason: 'connection_broken', message: message(e) }
        : e instanceof PcoAuthError || e instanceof PcoVersionUnsupportedError
          ? { reason: 'sync_error', message: message(e) }
          : undefined;
    const reason: AttentionReason = fatal?.reason ?? (e instanceof PlaylistMissingError ? 'playlist_missing' : 'sync_error');
    setMapping(ctx, m.id, { state: 'needs_attention', attentionReason: reason, ...NO_PLANS });
    recordItem(ctx, runId, m, startedAt, { result: 'error', error: message(e), errorKind: errorKind(e) });
    return {
      result: { ...base, result: 'error', state: 'needs_attention', attentionReason: reason, error: message(e) },
      ...(fatal ? { fatal } : {}),
    };
  }
}

/** Connection-wide failure: every enabled (non-frozen) mapping needs attention. No further syncing. */
function markAll(ctx: SyncCtx, reason: AttentionReason): void {
  ctx.db
    .update(mappings)
    .set({ state: 'needs_attention', attentionReason: reason, ...NO_PLANS, updatedAt: ctx.now() })
    .where(and(eq(mappings.enabled, true), ne(mappings.state, 'frozen')))
    .run();
}

async function run(ctx: SyncCtx, trigger: SyncTrigger, actor: Actor, targets: MappingRow[]): Promise<SyncRunSummary> {
  const requestsBefore = ctx.spotify.stats().requests;
  const runId = crypto.randomUUID();
  const startedAt = ctx.now();
  ctx.db
    .insert(syncRuns)
    .values({ id: runId, trigger, startedAt, status: 'running', actorKind: actor.kind, actorId: actorId(actor) })
    .run();

  const results: MappingResult[] = [];
  let fatal: Fatal | undefined;
  let crash: unknown;
  try {
    if (trigger === 'schedule') await refreshTracksIfDue(ctx);
    for (const m of targets) {
      const r = await runOne(ctx, runId, m, actor);
      results.push(r.result);
      if (r.fatal) {
        fatal = r.fatal;
        markAll(ctx, fatal.reason);
        break;
      }
    }
  } catch (e) {
    crash = e; // a bug or DB failure: still close the run
  }
  try {
    ctx.saveTracks?.(); // once per run, not per song
  } catch (e) {
    crash ??= e;
  }
  const spotifyRequests = ctx.spotify.stats().requests - requestsBefore;

  const errors = results.filter((r) => r.result === 'error');
  const status: SyncRunSummary['status'] =
    fatal || crash || (errors.length > 0 && errors.length === results.length)
      ? 'error'
      : errors.length > 0
        ? 'partial'
        : 'ok';
  const finishedAt = ctx.now();
  const errorList = [
    ...errors.map((r) => ({ mappingId: r.mappingId, error: r.error })),
    ...(crash ? [{ mappingId: null, error: message(crash) }] : []),
  ];
  ctx.db
    .update(syncRuns)
    .set({ finishedAt, status, errorsJson: errorList.length ? JSON.stringify(errorList) : null })
    .where(eq(syncRuns.id, runId))
    .run();
  audit(ctx.db, {
    actor,
    action: 'sync.run',
    targetType: 'sync_run',
    targetId: runId,
    after: {
      trigger,
      status,
      mappings: results.length,
      updated: results.filter((r) => r.result === 'updated').length,
      errors: errors.length,
      spotifyRequests,
      ...(fatal ? { stopped: fatal.message } : {}),
    },
  });
  ctx.log?.(`Sync finished: ${spotifyRequests} Spotify requests`);
  if (crash) throw crash;
  return { runId, trigger, status, startedAt, finishedAt, results, ...(fatal ? { error: fatal.message } : {}) };
}

function activeMappings(ctx: SyncCtx): MappingRow[] {
  return ctx.db
    .select()
    .from(mappings)
    .where(and(eq(mappings.enabled, true), ne(mappings.state, 'frozen')))
    .orderBy(asc(mappings.createdAt), asc(mappings.id))
    .all();
}

/** Syncs every enabled, non-frozen mapping in one run. A call while one is queued or running returns that promise. */
export function syncAll(ctx: SyncCtx, trigger: SyncTrigger, actor: Actor): Promise<SyncRunSummary> {
  if (runningAll) return runningAll;
  const p = exclusive(() => run(ctx, trigger, actor, activeMappings(ctx))).finally(() => {
    runningAll = null;
  });
  runningAll = p;
  return p;
}

/** Syncs one mapping in its own run, queued behind any running sync. Frozen or disabled mappings are skipped. */
export function syncMapping(ctx: SyncCtx, mappingId: string, trigger: SyncTrigger, actor: Actor): Promise<MappingResult> {
  return exclusive(async () => {
    const m = ctx.db.select().from(mappings).where(eq(mappings.id, mappingId)).get();
    if (!m) throw new Error(`Mapping ${mappingId} not found`);
    if (!m.enabled || m.state === 'frozen') {
      return {
        mappingId: m.id,
        name: m.name,
        result: 'skipped',
        state: m.state,
        attentionReason: m.attentionReason,
        added: [],
        removed: [],
      };
    }
    const summary = await run(ctx, trigger, actor, [m]);
    return summary.results[0]!;
  });
}
