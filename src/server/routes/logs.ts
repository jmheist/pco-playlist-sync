import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { exportAuditCsv, isValidAuditCursor, queryAudit } from '../audit/audit.js';
import type { RouteCtx } from './context.js';

export const AUDIT_DEFAULT_LIMIT = 100;
export const AUDIT_MAX_LIMIT = 500;

const filters = {
  action: z.string().trim().min(1).max(100).optional(),
  actorUserId: z.string().trim().min(1).max(64).optional(),
  targetId: z.string().trim().min(1).max(200).optional(),
  text: z.string().trim().min(1).max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};
const filterSchema = z.object(filters);
const pageSchema = z.object({
  ...filters,
  limit: z.coerce.number().int().min(1).max(AUDIT_MAX_LIMIT).default(AUDIT_DEFAULT_LIMIT),
  cursor: z.string().refine(isValidAuditCursor, 'invalid cursor').optional(),
});

/** Drops undefined keys (the audit query treats a present key as a filter). */
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function registerLogRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { db } = ctx.services;
  const { requireUser } = ctx.guards;

  app.get('/api/logs/audit', { preHandler: requireUser }, async (req) => queryAudit(db, defined(pageSchema.parse(req.query))));

  app.get('/api/logs/audit.csv', { preHandler: requireUser }, async (req, reply) => {
    const csv = exportAuditCsv(db, defined(filterSchema.parse(req.query)));
    const day = ctx.services.now().toISOString().slice(0, 10);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-log-${day}.csv"`)
      .send(csv);
  });
}
