import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, type Actor } from '../audit/audit.js';
import { mappingPlanChoice, mappings, mappingSkip, syncRunItems } from '../db/schema.js';
import type { PcoClient } from '../pco/client.js';
import { PcoHttpError } from '../pco/http.js';
import { localDay } from '../planning/setlist.js';
import { SpotifyApiError } from '../spotify/client.js';
import { planIdsOf, skipInputFor, skippedPlanIdsOf, skipWordsOf } from '../mappings/planIds.js';
import { syncMapping, type MappingResult } from '../sync/runner.js';
import { MAX_PLANS, normalizeSkipWords, SkipWordsError, withoutSkipped } from '../../shared/planSkip.js';
import type { PlanRef, PlanSummary, PlaylistType, SyncedSong, WaitingPlanRef } from '../../shared/types.js';
import { hasPlaceholders, namePlanFrom, nameProblem, renderName, stripPlaceholders } from '../../shared/playlistName.js';
import { descriptionProblemDetail, renderDescription } from '../../shared/playlistDescription.js';
import { pcoId, spotifyId } from './connections.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

type MappingRow = typeof mappings.$inferSelect;

const DEFAULT_WEEKS_BACK = 8;
const DEFAULT_WEEKS_AHEAD = 4;

const name = z.string().trim().min(1).max(100);
const weeks = z.number().int().min(0).max(52);
const playlistChoice = z.union([
  z.object({ existingId: spotifyId }).strict(),
  z.object({ create: z.object({ name: name.optional(), public: z.boolean().optional() }).strict() }).strict(),
]);
type PlaylistChoice = z.infer<typeof playlistChoice>;

const planIds = z.array(pcoId).min(1).max(MAX_PLANS);

// null (or blank) clears the description back to the default line.
const description = z.string().nullable();

const createSchema = z
  .object({
    type: z.enum(['setlist', 'songbook', 'plan']),
    serviceTypeId: pcoId,
    planId: pcoId.optional(),
    planIds: planIds.optional(),
    playlist: playlistChoice,
    weeksBack: weeks.optional(),
    weeksAhead: weeks.optional(),
    description: description.optional(),
    confirmReplace: z.boolean().default(false),
  })
  .refine((b) => b.type !== 'plan' || b.planId !== undefined || b.planIds !== undefined, {
    message: 'planIds is required for a plan playlist',
    path: ['planIds'],
  })
  .refine((b) => b.type === 'plan' || (b.planId === undefined && b.planIds === undefined), {
    message: 'planIds is only for plan playlists',
    path: ['planIds'],
  });

const patchSchema = z
  .object({
    name: name.optional(),
    // What the playlist follows. The kind can't change: each kind keeps different settings and history.
    serviceTypeId: pcoId.optional(),
    planId: pcoId.optional(),
    planIds: planIds.optional(),
    skipWords: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
    public: z.boolean().optional(),
    weeksBack: weeks.optional(),
    weeksAhead: weeks.optional(),
    playlist: playlistChoice.optional(),
    description: description.optional(),
    confirmReplace: z.boolean().default(false),
  })
  .strict();

const idParams = z.object({ id: z.string().min(1).max(64) });
const pinSchema = z.object({ planId: pcoId.nullable() });
const chooseSchema = z.object({ planId: pcoId });
const skipSchema = z.object({ planId: pcoId });
const skipParams = z.object({ id: z.string().min(1).max(64), planId: pcoId });

/** Refuses a name with unknown placeholders, or any placeholder on a songbook (same rules and words as the form). */
function checkName(name: string, type: PlaylistType, planCount = 1): void {
  const problem = nameProblem(name, type, planCount);
  if (problem) throw new ApiError(400, problem.code, problem.message, { placeholder: problem.placeholder });
}

/** Refuses a description that is too long or has bad placeholders (same rules and words as the form). */
function checkDescription(text: string, type: PlaylistType): void {
  const problem = descriptionProblemDetail(text, type);
  if (!problem) return;
  throw new ApiError(400, problem.code, problem.message, 'placeholder' in problem ? { placeholder: problem.placeholder } : undefined);
}

/** A description template as stored: trimmed, and null for blank or missing (the default line). */
const templateOf = (text: string | null | undefined): string | null => text?.trim() || null;

/** Wraps PCO 404s for IDs the caller supplied as a 400. */
async function pcoLookup<T>(fn: () => Promise<T>, code: string, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PcoHttpError && e.status === 404) throw new ApiError(400, code, message);
    throw e;
  }
}

type PlanLookup = { state: 'found'; plan: PlanSummary } | { state: 'missing' } | { state: 'unknown' };

/** Per-request cache of live PCO names (service types once, plans once each). Failures give null. */
function nameCache(pco: PcoClient | null) {
  let types: Promise<Map<string, string> | null> | null = null;
  const plans = new Map<string, Promise<PlanLookup>>();
  return {
    async serviceType(id: string | null): Promise<string | null> {
      if (!pco || !id) return null;
      types ??= pco
        .listServiceTypes()
        .then((ts) => new Map(ts.map((t) => [t.id, t.name])))
        .catch(() => null);
      return (await types)?.get(id) ?? null;
    },
    /** found, gone from Planning Center (404), or unknown (any other failure, or not connected). */
    planLookup(serviceTypeId: string | null, planId: string | null): Promise<PlanLookup> {
      if (!pco || !serviceTypeId || !planId) return Promise.resolve({ state: 'unknown' });
      const key = `${serviceTypeId}/${planId}`;
      let p = plans.get(key);
      if (!p) {
        p = pco.getPlan(serviceTypeId, planId).then(
          (plan): PlanLookup => ({ state: 'found', plan }),
          (e: unknown): PlanLookup => ({ state: e instanceof PcoHttpError && e.status === 404 ? 'missing' : 'unknown' }),
        );
        plans.set(key, p);
      }
      return p;
    },
    async plan(serviceTypeId: string | null, planId: string | null): Promise<string | null> {
      const r = await this.planLookup(serviceTypeId, planId);
      return r.state === 'found' ? r.plan.title : null;
    },
  };
}

/** The plan that starts first (ties keep the chosen order). */
function earliestPlan(plans: PlanSummary[]): PlanSummary {
  return plans.reduce((a, p) => (p.firstTimeStart.getTime() < a.firstTimeStart.getTime() ? p : a));
}

function parseJson<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** A stored song entry; rows written before songs carried their resolution have only the keys. */
function toSynced(v: Partial<SyncedSong> & { songId: string }): SyncedSong {
  return {
    songId: v.songId,
    arrangementId: v.arrangementId ?? null,
    title: v.title ?? null,
    author: v.author ?? null,
    trackId: v.trackId ?? null,
    source: v.source ?? null,
    reviewReason: v.reviewReason ?? null,
    track: v.track ?? null,
  };
}

export function registerMappingRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db } = s;
  const { requireUser } = ctx.guards;

  const getRow = (id: string): MappingRow => {
    const m = db.select().from(mappings).where(eq(mappings.id, id)).get();
    if (!m) throw new ApiError(404, 'not_found', 'Mapping not found');
    return m;
  };

  async function view(m: MappingRow, names: ReturnType<typeof nameCache>) {
    const ids = planIdsOf(m);
    const lookups = await Promise.all(ids.map((id) => names.planLookup(m.serviceTypeId, id)));
    const found = lookups.flatMap((l) => (l.state === 'found' ? [l.plan] : []));
    // Only a plan Planning Center says is gone counts as missing; a failed lookup is unknown.
    const missingPlanIds = ids.filter((_, i) => lookups[i]!.state === 'missing');
    const tz = s.settings.get('orgTimeZone');
    const live = s.pcoConnected();
    return {
      id: m.id,
      type: m.type,
      name: m.name,
      nameTemplate: m.nameTemplate,
      description: m.descriptionTemplate,
      serviceTypeId: m.serviceTypeId,
      serviceTypeName: await names.serviceType(m.serviceTypeId),
      planId: m.planId,
      planTitle: m.type === 'plan' ? await names.plan(m.serviceTypeId, m.planId) : null,
      planIds: ids,
      // The plans Planning Center still has, in chosen order. Ones it says are gone are in missingPlanIds; ones whose
      // lookup failed are in neither (planIds minus missingPlanIds is the set the playlist follows).
      plans: found.map((p) => ({ id: p.id, title: p.title, date: localDay(p.firstTimeStart, tz) })),
      missingPlanIds: live ? missingPlanIds : [],
      missingPlanCount: live ? missingPlanIds.length : 0,
      skipWords: skipWordsOf(m),
      skippedPlanIds: [...skippedPlanIdsOf(db, m.id)],
      spotifyPlaylistId: m.spotifyPlaylistId,
      public: m.isPublic,
      enabled: m.enabled,
      pinnedPlanId: m.pinnedPlanId,
      currentPlanId: m.currentPlanId,
      weeksBack: m.windowWeeksBack,
      weeksAhead: m.windowWeeksAhead,
      state: m.state,
      attentionReason: m.attentionReason,
      lastSyncedAt: m.lastSyncedAt,
      trackCount: m.lastTrackCount,
      // As the last sync decided them (see the runner); null unless the attention reason uses them.
      attentionPlan: parseJson<WaitingPlanRef>(m.attentionPlanJson),
      candidatePlans: parseJson<PlanRef[]>(m.candidatePlansJson),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }

  const liveNames = () => nameCache(s.pcoConnected() ? s.pco() : null);

  const namePlan = (p: PlanSummary) => ({ title: p.title, date: localDay(p.firstTimeStart, s.settings.get('orgTimeZone')) });

  /** The next plan of a service type that hasn't ended: what a new setlist will most likely follow. */
  async function nextPlan(serviceTypeId: string, m: MappingRow | null = null): Promise<PlanSummary | null> {
    const now = s.now();
    const listed = await s.pco().listPlans(serviceTypeId, { from: new Date(now.getTime() - 86_400_000), to: new Date(now.getTime() + 90 * 86_400_000) });
    const input = m
      ? skipInputFor(s, m)
      : { skippedPlanIds: new Set<string>(), playlistWords: [], globalWords: s.settings.get('skipWords'), pinnedPlanId: null };
    return withoutSkipped(listed, input).filter((p) => p.lastTimeEnd.getTime() > now.getTime()).sort((a, b) => a.firstTimeStart.getTime() - b.firstTimeStart.getTime())[0] ?? null;
  }

  /**
   * The name to give Spotify now for a template. The next sync corrects it if the plan it follows turns out different;
   * with no plan to fill it from, the template's plain words (or the fallback) are used until there is one.
   */
  async function renderNow(template: string, plans: PlanSummary[], fallback: string): Promise<string> {
    const np = namePlanFrom(plans.map(namePlan));
    if (np) return renderName(template, np);
    return stripPlaceholders(template) || fallback;
  }

  /** The description to give Spotify now for a template: filled from the plans if there are any, else its plain words. */
  const renderDescriptionNow = (template: string, plans: PlanSummary[]): string => renderDescription(template, namePlanFrom(plans.map(namePlan)));

  /** The plans a mapping's name follows right now (earliest first), if Planning Center can tell us. */
  async function currentNamePlans(m: MappingRow): Promise<PlanSummary[]> {
    if (!m.serviceTypeId || m.type === 'songbook') return [];
    const st = m.serviceTypeId;
    try {
      if (m.type === 'plan') {
        const found: PlanSummary[] = [];
        for (const pid of planIdsOf(m)) {
          try {
            found.push(await s.pco().getPlan(st, pid));
          } catch (e) {
            if (!(e instanceof PcoHttpError && e.status === 404)) throw e;
          }
        }
        return found.sort((a, b) => a.firstTimeStart.getTime() - b.firstTimeStart.getTime());
      }
      const one = m.currentPlanId ? await s.pco().getPlan(st, m.currentPlanId) : m.type === 'setlist' ? await nextPlan(st, m) : null;
      return one ? [one] : [];
    } catch (e) {
      if (e instanceof PcoHttpError) return [];
      throw e;
    }
  }

  /** Syncs one mapping now. Sync failures (Spotify down, etc.) come back as an error result, never as a failed request. */
  async function syncNow(id: string, actor: Actor): Promise<MappingResult> {
    try {
      return await syncMapping(s.syncCtx(), id, 'manual', actor);
    } catch (e) {
      const m = getRow(id);
      return {
        mappingId: id,
        name: m.name,
        result: 'error',
        state: m.state,
        attentionReason: m.attentionReason,
        added: [],
        removed: [],
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * Resolves the playlist for a create or swap. Existing: must be the account's own, unused by another mapping,
   * and confirmed if it has tracks. Create: makes it on Spotify now.
   */
  async function resolvePlaylist(
    choice: PlaylistChoice,
    confirmReplace: boolean,
    defaultName: string,
    selfId: string | null,
    descriptionText?: string,
  ): Promise<{ id: string; name: string; public: boolean }> {
    if ('existingId' in choice) {
      const used = db.select().from(mappings).where(eq(mappings.spotifyPlaylistId, choice.existingId)).get();
      if (used && used.id !== selfId) {
        throw new ApiError(409, 'playlist_in_use', 'That playlist is already used by another mapping', { mappingId: used.id });
      }
      const own = (await s.spotify.listOwnPlaylists()).find((p) => p.id === choice.existingId);
      if (!own) throw new ApiError(400, 'playlist_not_owned', 'Pick one of the connected account’s own playlists');
      if (own.trackCount > 0 && !confirmReplace) {
        throw new ApiError(400, 'confirm_replace_required', 'This playlist has tracks that will be replaced', {
          trackCount: own.trackCount,
        });
      }
      return { id: own.id, name: own.name, public: own.public };
    }
    const nm = choice.create.name ?? defaultName;
    const isPublic = choice.create.public ?? false; // new playlists are private by default
    const { id } = await s.spotify.createPlaylist(nm, isPublic, descriptionText);
    return { id, name: nm, public: isPublic };
  }

  /** Runs the write; a lost race on the playlist's unique index becomes the same 409 as the pre-check. */
  function writeOrConflict(playlistId: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      if (/UNIQUE constraint failed: mappings\.spotify_playlist_id/.test(String(e))) {
        const used = db.select({ id: mappings.id }).from(mappings).where(eq(mappings.spotifyPlaylistId, playlistId)).get();
        throw new ApiError(409, 'playlist_in_use', 'That playlist is already used by another mapping', { mappingId: used?.id ?? null });
      }
      throw e;
    }
  }

  app.get('/api/mappings', { preHandler: requireUser }, async () => {
    const names = liveNames();
    const rows = db.select().from(mappings).orderBy(mappings.createdAt, mappings.id).all();
    return Promise.all(rows.map((m) => view(m, names)));
  });

  app.get('/api/mappings/:id', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    return view(getRow(id), liveNames());
  });

  // The playlist's songs as the latest sync resolved them ("Change match" opens the review screen for one).
  // Database only: what the runner recorded, no PCO or Spotify calls. Repeats (reprises) are listed once.
  app.get('/api/mappings/:id/songs', { preHandler: requireUser }, async (req): Promise<{ songs: SyncedSong[] }> => {
    const { id } = idParams.parse(req.params);
    getRow(id);
    const latest = db
      .select({ songsJson: syncRunItems.songsJson })
      .from(syncRunItems)
      .where(and(eq(syncRunItems.mappingId, id), isNotNull(syncRunItems.songsJson)))
      .orderBy(desc(syncRunItems.startedAt), desc(sql`rowid`))
      .limit(1)
      .get();
    const all = parseJson<unknown>(latest?.songsJson ?? null);
    if (!Array.isArray(all)) return { songs: [] };
    const seen = new Set<string>();
    const songs: SyncedSong[] = [];
    for (const raw of all as (Partial<SyncedSong> & { songId: string })[]) {
      if (!raw || typeof raw.songId !== 'string') continue;
      const key = `${raw.songId}:${raw.arrangementId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      songs.push(toSynced(raw));
    }
    return { songs };
  });

  app.post('/api/mappings', { preHandler: requireUser }, async (req, reply) => {
    const b = createSchema.parse(req.body);
    const requestedName = 'create' in b.playlist ? b.playlist.create.name : undefined;
    if (requestedName !== undefined) checkName(requestedName, b.type, b.type === 'plan' ? new Set(b.planIds ?? [b.planId]).size : 1);
    const descriptionTemplate = templateOf(b.description);
    if (descriptionTemplate !== null) checkDescription(descriptionTemplate, b.type);
    const pco = s.pco();
    const types = await pco.listServiceTypes();
    const st = types.find((t) => t.id === b.serviceTypeId);
    if (!st) throw new ApiError(400, 'unknown_service_type', 'That service type was not found in Planning Center');

    let defaultName: string;
    let plan: PlanSummary | null = null;
    let namePlans: PlanSummary[] = [];
    let chosenIds: string[] = [];
    if (b.type === 'plan') {
      chosenIds = [...new Set(b.planIds ?? [b.planId!])];
      const looked = await Promise.all(
        chosenIds.map((pid) => pcoLookup(() => pco.getPlan(st.id, pid), 'unknown_plan', 'That plan was not found in Planning Center')),
      );
      plan = earliestPlan(looked);
      namePlans = looked;
      defaultName = plan.title ?? `${st.name} – ${localDay(plan.firstTimeStart, s.settings.get('orgTimeZone'))}`;
    } else {
      defaultName = `${st.name} – ${b.type === 'setlist' ? 'Setlist' : 'Songbook'}`;
    }

    const nameTemplate = requestedName !== undefined && hasPlaceholders(requestedName) ? requestedName : null;
    let choice = b.playlist;
    if (nameTemplate !== null && 'create' in choice) {
      if (b.type === 'setlist') plan = await nextPlan(st.id);
      choice = { create: { ...choice.create, name: await renderNow(nameTemplate, b.type === 'plan' ? namePlans : plan ? [plan] : [], defaultName) } };
    }
    // A description with placeholders is filled from the same plan(s) the name uses.
    let descriptionNow: string | undefined;
    if (descriptionTemplate !== null) {
      if (b.type === 'setlist' && plan === null && hasPlaceholders(descriptionTemplate)) plan = await nextPlan(st.id);
      descriptionNow = renderDescriptionNow(descriptionTemplate, b.type === 'plan' ? namePlans : plan ? [plan] : []);
    }
    const playlist = await resolvePlaylist(choice, b.confirmReplace, defaultName, null, descriptionNow);
    if (descriptionNow !== undefined && 'existingId' in choice) {
      await s.spotify.updatePlaylistDetails(playlist.id, { description: descriptionNow });
    }
    const now = s.now();
    const row = {
      id: crypto.randomUUID(),
      type: b.type as PlaylistType,
      name: playlist.name,
      nameTemplate,
      descriptionTemplate,
      descriptionLastSet: descriptionNow ?? null,
      serviceTypeId: st.id,
      planId: plan && b.type === 'plan' ? plan.id : null,
      planIdsJson: b.type === 'plan' ? JSON.stringify(chosenIds) : null,
      spotifyPlaylistId: playlist.id,
      isPublic: playlist.public,
      windowWeeksBack: b.weeksBack ?? DEFAULT_WEEKS_BACK,
      windowWeeksAhead: b.weeksAhead ?? DEFAULT_WEEKS_AHEAD,
      createdAt: now,
      updatedAt: now,
    };
    writeOrConflict(row.spotifyPlaylistId, () => db.insert(mappings).values(row).run());
    audit(db, {
      actor: req.actor!,
      action: 'mapping.created',
      targetType: 'mapping',
      targetId: row.id,
      after: {
        type: row.type,
        name: row.name,
        nameTemplate: row.nameTemplate,
        description: row.descriptionTemplate,
        serviceTypeId: row.serviceTypeId,
        planId: row.planId,
        planIds: b.type === 'plan' ? chosenIds : null,
        spotifyPlaylistId: row.spotifyPlaylistId,
        public: row.isPublic,
        createdPlaylist: 'create' in b.playlist,
        weeksBack: row.windowWeeksBack,
        weeksAhead: row.windowWeeksAhead,
      },
    });
    const sync = await syncNow(row.id, req.actor!);
    return reply.code(201).send({ mapping: await view(getRow(row.id), liveNames()), sync });
  });

  app.patch('/api/mappings/:id', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    // Normalize skipWords first so its own errors (too many / too long) answer skip_words_invalid.
    let raw = req.body;
    if (raw && typeof raw === 'object' && Array.isArray((raw as { skipWords?: unknown }).skipWords)) {
      const words = (raw as { skipWords: unknown[] }).skipWords;
      if (words.every((w) => typeof w === 'string')) {
        try {
          raw = { ...raw, skipWords: normalizeSkipWords(words as string[]) };
        } catch (e) {
          if (e instanceof SkipWordsError) throw new ApiError(400, e.code, e.message);
          throw e;
        }
      }
    }
    const b = patchSchema.parse(raw);
    const m0 = getRow(id);
    const changes: Partial<typeof mappings.$inferInsert> = {};
    let skipWordsChanged = false;

    // Following another service type or plan: checked against Planning Center, then the playlist starts afresh
    // (no pin, no same-day choices, no current plan) and re-syncs. The Spotify playlist and its name stay.
    const stChanged = b.serviceTypeId !== undefined && b.serviceTypeId !== m0.serviceTypeId;
    const requestedIds = b.planIds ?? (b.planId !== undefined ? [b.planId] : undefined);
    const newIds = requestedIds ? [...new Set(requestedIds)] : undefined;
    const currentIds = planIdsOf(m0);
    const planChanged = newIds !== undefined && (newIds.length !== currentIds.length || newIds.some((x, i) => x !== currentIds[i]));
    if (newIds !== undefined && m0.type !== 'plan') throw new ApiError(400, 'plan_only_for_plan', 'Only a plan playlist follows plans');
    if (b.skipWords !== undefined && m0.type === 'plan') {
      throw new ApiError(400, 'skip_not_for_plans', 'A Plans playlist follows exactly the plans you chose; there is nothing to skip');
    }
    if (b.skipWords !== undefined) {
      const json = b.skipWords.length ? JSON.stringify(b.skipWords) : null; // already normalized above
      if (json !== m0.skipWordsJson) {
        changes.skipWordsJson = json;
        skipWordsChanged = true;
      }
    }
    if (stChanged && m0.type === 'plan' && !planChanged) {
      throw new ApiError(400, 'plan_required', 'Choose plans from the new service type');
    }
    const followChanged = stChanged || planChanged;
    if (followChanged) {
      const st = b.serviceTypeId ?? m0.serviceTypeId!;
      if (stChanged && !(await s.pco().listServiceTypes()).some((t) => t.id === st)) {
        throw new ApiError(400, 'unknown_service_type', 'That service type was not found in Planning Center');
      }
      let first: PlanSummary | null = null;
      if (planChanged) {
        const looked = await Promise.all(
          newIds!.map((pid) => pcoLookup(() => s.pco().getPlan(st, pid), 'unknown_plan', 'That plan was not found in Planning Center')),
        );
        first = earliestPlan(looked);
      }
      Object.assign(changes, {
        serviceTypeId: st,
        ...(first ? { planId: first.id, planIdsJson: JSON.stringify(newIds) } : {}),
        pinnedPlanId: null,
        currentPlanId: null,
        state: 'ok',
        attentionReason: null,
        attentionPlanJson: null,
        candidatePlansJson: null,
      });
    }
    // Name rendering below sees what the playlist will follow.
    const m: MappingRow = { ...m0, ...(followChanged ? { serviceTypeId: changes.serviceTypeId!, planId: changes.planId ?? m0.planId, planIdsJson: changes.planIdsJson ?? m0.planIdsJson, currentPlanId: null } : {}) };

    // A name with placeholders becomes the template; the playlist gets it filled from the plan it follows now.
    let wantedName: string | undefined;
    if (b.name !== undefined || newIds !== undefined) {
      checkName(b.name ?? m0.nameTemplate ?? m0.name, m.type, m.type === 'plan' ? (newIds ?? currentIds).length : 1);
    }
    if (b.name !== undefined) {
      const template = hasPlaceholders(b.name) ? b.name : null;
      if (template !== m.nameTemplate) changes.nameTemplate = template;
      wantedName = template === null ? b.name : await renderNow(template, await currentNamePlans(m), m.name);
    }

    // A changed description is written to Spotify now, filled from the plan the playlist follows. Clearing it
    // (null or blank) goes back to the default line for future playlists and leaves Spotify's text as it is.
    let wantedDescription: string | undefined;
    if (b.description !== undefined) {
      const template = templateOf(b.description);
      if (template !== null) checkDescription(template, m.type);
      if (template !== m.descriptionTemplate) {
        changes.descriptionTemplate = template;
        if (template === null) changes.descriptionLastSet = null;
        else wantedDescription = renderDescriptionNow(template, await currentNamePlans(m));
      }
    }

    let playlistId = m.spotifyPlaylistId;
    if (b.playlist && !('existingId' in b.playlist && b.playlist.existingId === m.spotifyPlaylistId)) {
      // Swap: the old Spotify playlist is left untouched.
      const p = await resolvePlaylist(b.playlist, b.confirmReplace, wantedName ?? m.name, m.id);
      if (p.id !== m.spotifyPlaylistId) {
        playlistId = p.id;
        changes.spotifyPlaylistId = p.id;
        changes.name = p.name;
        changes.isPublic = p.public;
        if (m.attentionReason === 'playlist_missing') Object.assign(changes, { state: 'ok', attentionReason: null });
        // The new playlist gets the description too (it carries the old one's text or the default line otherwise).
        const template = changes.descriptionTemplate !== undefined ? changes.descriptionTemplate : m.descriptionTemplate;
        if (wantedDescription === undefined && template) wantedDescription = renderDescriptionNow(template, await currentNamePlans(m));
      }
    }

    const details: { name?: string; public?: boolean; description?: string } = {};
    if (wantedDescription !== undefined) details.description = wantedDescription;
    if (wantedName !== undefined && wantedName !== (changes.name ?? m.name)) details.name = wantedName;
    if (b.public !== undefined && b.public !== (changes.isPublic ?? m.isPublic)) details.public = b.public;
    if (Object.keys(details).length) {
      try {
        await s.spotify.updatePlaylistDetails(playlistId, details);
      } catch (e) {
        if (e instanceof SpotifyApiError && e.status === 404) {
          throw new ApiError(409, 'playlist_missing', 'The Spotify playlist no longer exists; recreate it or pick another');
        }
        throw e;
      }
      if (details.name !== undefined) changes.name = details.name;
      if (details.public !== undefined) changes.isPublic = details.public;
      if (details.description !== undefined) changes.descriptionLastSet = details.description;
    }
    if (b.enabled !== undefined && b.enabled !== m.enabled) changes.enabled = b.enabled;
    if (b.weeksBack !== undefined && b.weeksBack !== m.windowWeeksBack) changes.windowWeeksBack = b.weeksBack;
    if (b.weeksAhead !== undefined && b.weeksAhead !== m.windowWeeksAhead) changes.windowWeeksAhead = b.weeksAhead;

    const keys = Object.keys(changes) as (keyof typeof changes)[];
    if (!keys.length) return { mapping: await view(m, liveNames()), sync: null };

    writeOrConflict(playlistId, () =>
      db
        .update(mappings)
        .set({ ...changes, updatedAt: s.now() })
        .where(eq(mappings.id, id))
        .run(),
    );
    audit(db, {
      actor: req.actor!,
      action: 'mapping.updated',
      targetType: 'mapping',
      targetId: id,
      before: Object.fromEntries(keys.map((k) => [k, m0[k as keyof MappingRow]])),
      after: changes,
    });
    if (followChanged) db.delete(mappingPlanChoice).where(eq(mappingPlanChoice.mappingId, id)).run();
    const resync =
      followChanged ||
      changes.spotifyPlaylistId !== undefined ||
      changes.windowWeeksBack !== undefined ||
      changes.windowWeeksAhead !== undefined ||
      skipWordsChanged ||
      changes.enabled === true;
    const sync = resync ? await syncNow(id, req.actor!) : null;
    return { mapping: await view(getRow(id), liveNames()), sync };
  });

  app.delete('/api/mappings/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const m = getRow(id);
    db.delete(mappings).where(eq(mappings.id, id)).run(); // the Spotify playlist is left as it is
    audit(db, {
      actor: req.actor!,
      action: 'mapping.deleted',
      targetType: 'mapping',
      targetId: id,
      before: { type: m.type, name: m.name, serviceTypeId: m.serviceTypeId, planId: m.planId, spotifyPlaylistId: m.spotifyPlaylistId },
    });
    return reply.code(204).send();
  });

  app.post('/api/mappings/:id/recreate-playlist', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    const m = getRow(id);
    if (m.attentionReason !== 'playlist_missing') {
      throw new ApiError(409, 'playlist_not_missing', 'Only a mapping whose playlist is missing can recreate it');
    }
    const { id: newId } = await s.spotify.createPlaylist(m.name, m.isPublic, m.descriptionTemplate ? (m.descriptionLastSet ?? undefined) : undefined);
    db.update(mappings)
      .set({ spotifyPlaylistId: newId, state: 'ok', attentionReason: null, updatedAt: s.now() })
      .where(eq(mappings.id, id))
      .run();
    audit(db, {
      actor: req.actor!,
      action: 'mapping.updated',
      targetType: 'mapping',
      targetId: id,
      before: { spotifyPlaylistId: m.spotifyPlaylistId },
      after: { spotifyPlaylistId: newId, recreated: true },
    });
    const sync = await syncNow(id, req.actor!);
    return { mapping: await view(getRow(id), liveNames()), sync };
  });

  /** A setlist's plan, checked against PCO and still to come. */
  async function futureSetlistPlan(m: MappingRow, planId: string) {
    if (m.type !== 'setlist' || !m.serviceTypeId) throw new ApiError(400, 'not_a_setlist', 'Only setlists can be pinned or choose a plan');
    const st = m.serviceTypeId;
    const plan = await pcoLookup(() => s.pco().getPlan(st, planId), 'unknown_plan', 'That plan was not found in Planning Center');
    if (plan.lastTimeEnd.getTime() <= s.now().getTime()) throw new ApiError(400, 'plan_ended', 'That plan has already ended');
    return plan;
  }

  app.post('/api/mappings/:id/pin', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { planId } = pinSchema.parse(req.body);
    const m = getRow(id);
    if (m.type !== 'setlist') throw new ApiError(400, 'not_a_setlist', 'Only setlists can be pinned');
    if (planId !== null) await futureSetlistPlan(m, planId);
    db.update(mappings).set({ pinnedPlanId: planId, updatedAt: s.now() }).where(eq(mappings.id, id)).run();
    // Pinning a plan is asking for it, so a skip on it no longer applies.
    if (planId !== null) db.delete(mappingSkip).where(and(eq(mappingSkip.mappingId, id), eq(mappingSkip.planId, planId))).run();
    audit(db, {
      actor: req.actor!,
      action: 'mapping.pinned',
      targetType: 'mapping',
      targetId: id,
      before: { pinnedPlanId: m.pinnedPlanId },
      after: { pinnedPlanId: planId },
    });
    const sync = await syncNow(id, req.actor!);
    return { mapping: await view(getRow(id), liveNames()), sync };
  });

  /** Setlists and songbooks pick plans from the service type's calendar; a Plans playlist already lists exactly its plans. */
  function skippable(m: MappingRow): void {
    if (m.type === 'plan') throw new ApiError(400, 'skip_not_for_plans', 'A Plans playlist follows exactly the plans you chose; there is nothing to skip');
  }

  app.post('/api/mappings/:id/skip', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { planId } = skipSchema.parse(req.body);
    const m = getRow(id);
    skippable(m);
    const actor = req.actor!;
    // The plan isn't checked against Planning Center: a plan that has gone is harmless to skip.
    db.insert(mappingSkip)
      .values({ mappingId: id, planId, skippedBy: actor.kind === 'user' ? actor.userId : null, skippedAt: s.now() })
      .onConflictDoNothing()
      .run();
    if (m.pinnedPlanId === planId) db.update(mappings).set({ pinnedPlanId: null, updatedAt: s.now() }).where(eq(mappings.id, id)).run();
    audit(db, {
      actor,
      action: 'plan.skipped',
      targetType: 'mapping',
      targetId: id,
      after: { planId, ...(m.pinnedPlanId === planId ? { unpinned: true } : {}) },
    });
    const sync = await syncNow(id, actor);
    return { mapping: await view(getRow(id), liveNames()), sync };
  });

  app.delete('/api/mappings/:id/skip/:planId', { preHandler: requireUser }, async (req) => {
    const { id, planId } = skipParams.parse(req.params);
    const m = getRow(id);
    skippable(m);
    db.delete(mappingSkip).where(and(eq(mappingSkip.mappingId, id), eq(mappingSkip.planId, planId))).run();
    audit(db, { actor: req.actor!, action: 'plan.unskipped', targetType: 'mapping', targetId: id, after: { planId } });
    const sync = await syncNow(id, req.actor!);
    return { mapping: await view(getRow(id), liveNames()), sync };
  });

  app.post('/api/mappings/:id/choose-plan', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { planId } = chooseSchema.parse(req.body);
    const m = getRow(id);
    if (m.type !== 'setlist') throw new ApiError(400, 'not_a_setlist', 'Only setlists can choose a plan');
    // Only one of the same-day plans the last sync offered (it decided which plans clash, in the org time zone).
    const candidates = parseJson<PlanRef[]>(m.candidatePlansJson) ?? [];
    if (!candidates.some((c) => c.id === planId)) {
      throw new ApiError(400, 'not_a_candidate', 'Choose one of the plans offered for this setlist');
    }
    const plan = await futureSetlistPlan(m, planId);
    const planDate = localDay(plan.firstTimeStart, s.settings.get('orgTimeZone'));
    const actor = req.actor!;
    const chosenBy = actor.kind === 'user' ? actor.userId : null;
    const before = db
      .select()
      .from(mappingPlanChoice)
      .where(eq(mappingPlanChoice.mappingId, id))
      .all()
      .find((c) => c.planDate === planDate);
    db.insert(mappingPlanChoice)
      .values({ mappingId: id, planDate, chosenPlanId: planId, chosenBy, createdAt: s.now() })
      .onConflictDoUpdate({
        target: [mappingPlanChoice.mappingId, mappingPlanChoice.planDate],
        set: { chosenPlanId: planId, chosenBy, createdAt: s.now() },
      })
      .run();
    audit(db, {
      actor,
      action: 'mapping.plan_chosen',
      targetType: 'mapping',
      targetId: id,
      before: before ? { planDate, chosenPlanId: before.chosenPlanId } : null,
      after: { planDate, chosenPlanId: planId },
    });
    const sync = await syncNow(id, actor);
    return { mapping: await view(getRow(id), liveNames()), sync };
  });
}
