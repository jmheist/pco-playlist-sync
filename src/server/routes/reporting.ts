import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ReportV1 } from '../../shared/report.js';
import { buildDiagnostics } from '../reporting/diagnostics.js';
import { detectRuntime } from '../reporting/reporter.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

const patchSchema = z
  .object({ enabled: z.boolean().optional(), noticeSeen: z.boolean().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });

export function registerReportingRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { settings, db } = ctx.services;
  const { requireUser } = ctx.guards;

  const view = () => {
    const last = settings.get('reportingLastReport');
    let lastBody: ReportV1 | null;
    try {
      lastBody = last ? (JSON.parse(last.body) as ReportV1) : null;
    } catch {
      lastBody = null;
    }
    return {
      enabled: settings.get('reportingEnabled'),
      noticeSeen: settings.get('reportingNoticeSeen'),
      forcedOff: ctx.config.reportingForcedOff,
      lastSentAt: last?.sentAt ?? null,
      lastBody,
    };
  };

  app.get('/api/reporting', { preHandler: requireUser }, async () => view());

  // Only the two switches are writable here; the last report is written by the reporter alone.
  app.patch('/api/reporting', { preHandler: requireUser }, async (req) => {
    const body = patchSchema.parse(req.body);
    if (ctx.config.reportingForcedOff) throw new ApiError(409, 'reporting_forced_off', 'Usage reporting is turned off for this install');
    if (body.enabled !== undefined && body.enabled !== settings.get('reportingEnabled')) settings.set('reportingEnabled', body.enabled, req.actor!);
    // Choosing on/off in Settings counts as having been told.
    const seen = body.noticeSeen ?? (body.enabled !== undefined ? true : undefined);
    if (seen !== undefined && seen !== settings.get('reportingNoticeSeen')) settings.set('reportingNoticeSeen', seen, req.actor!);
    return view();
  });

  app.get('/api/diagnostics', { preHandler: requireUser }, async () => ({
    text: buildDiagnostics(db, settings, {
      appVersion: ctx.version,
      runtime: detectRuntime(),
      arch: process.arch,
      now: ctx.services.now(),
    }),
  }));
}
