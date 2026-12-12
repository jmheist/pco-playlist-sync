import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mappings, syncRunItems, syncRuns } from '../db/schema.js';
import { syncAll, syncMapping, type SyncTrigger } from '../sync/runner.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

const idParams = z.object({ id: z.string().min(1).max(64) });
const runsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

/** API-key calls (Companion) are recorded as 'api', signed-in users as 'manual'. */
export const triggerFor = (req: FastifyRequest): SyncTrigger => (req.actor?.kind === 'api_key' ? 'api' : 'manual');

function parseJson(v: string | null): unknown {
  if (v === null) return null;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return null;
  }
}

/** Sync now, for one mapping or all of them (shared with the Companion routes). */
export function syncActions(ctx: RouteCtx) {
  const s = ctx.services;
  const assertMapping = (id: string): void => {
    if (!s.db.select({ id: mappings.id }).from(mappings).where(eq(mappings.id, id)).get()) {
      throw new ApiError(404, 'not_found', 'Mapping not found');
    }
  };
  return {
    // A call while a full sync is running gets that run's result (the runner shares the in-flight promise).
    all: (req: FastifyRequest) => syncAll(s.syncCtx(), triggerFor(req), req.actor!),
    one: (req: FastifyRequest, id: string) => {
      assertMapping(id);
      return syncMapping(s.syncCtx(), id, triggerFor(req), req.actor!);
    },
  };
}

export function registerSyncRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { db } = ctx.services;
  const { requireUser, requireUserOrApiKey } = ctx.guards;
  const sync = syncActions(ctx);

  app.post('/api/sync/all', { preHandler: requireUserOrApiKey }, async (req) => sync.all(req));

  app.post('/api/sync/mappings/:id', { preHandler: requireUserOrApiKey }, async (req) => {
    const { id } = idParams.parse(req.params);
    return sync.one(req, id);
  });

  app.get('/api/sync/runs', { preHandler: requireUser }, async (req) => {
    const { limit } = runsQuery.parse(req.query);
    return db
      .select()
      .from(syncRuns)
      .orderBy(desc(syncRuns.startedAt), desc(sql`rowid`))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        trigger: r.trigger,
        status: r.status,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        actorKind: r.actorKind,
        actorId: r.actorId,
        errors: parseJson(r.errorsJson),
      }));
  });

  app.get('/api/sync/runs/:id', { preHandler: requireUser }, async (req) => {
    const { id } = idParams.parse(req.params);
    const r = db.select().from(syncRuns).where(eq(syncRuns.id, id)).get();
    if (!r) throw new ApiError(404, 'not_found', 'Sync run not found');
    const names = new Map(db.select({ id: mappings.id, name: mappings.name }).from(mappings).all().map((m) => [m.id, m.name]));
    const items = db
      .select()
      .from(syncRunItems)
      .where(eq(syncRunItems.runId, id))
      .orderBy(syncRunItems.startedAt, sql`rowid`)
      .all()
      .map((i) => ({
        id: i.id,
        mappingId: i.mappingId,
        mappingName: i.mappingId ? (names.get(i.mappingId) ?? null) : null,
        result: i.result,
        added: parseJson(i.addedJson) ?? [],
        removed: parseJson(i.removedJson) ?? [],
        error: i.error,
        startedAt: i.startedAt,
        finishedAt: i.finishedAt,
      }));
    return {
      id: r.id,
      trigger: r.trigger,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      actorKind: r.actorKind,
      actorId: r.actorId,
      errors: parseJson(r.errorsJson),
      items,
    };
  });
}
