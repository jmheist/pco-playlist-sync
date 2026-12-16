import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { makeGuards } from './auth/guard.js';
import type { Config } from './config.js';
import { users } from './db/schema.js';
import { loggerOptions, type LogStream } from './logging.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCompanionRoutes } from './routes/companion.js';
import { registerConnectionRoutes } from './routes/connections.js';
import type { RouteCtx } from './routes/context.js';
import { registerCsrfGuard } from './routes/csrf.js';
import { registerErrorHandler } from './routes/errors.js';
import { registerLogRoutes } from './routes/logs.js';
import { registerMappingRoutes } from './routes/mappings.js';
import { registerReportingRoutes } from './routes/reporting.js';
import { registerReviewRoutes } from './routes/review.js';
import { registerBackupRoutes, registerSettingsRoutes } from './routes/settings.js';
import { registerThemeRoutes } from './routes/theme.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerSyncRoutes } from './routes/sync.js';
import { registerUserRoutes } from './routes/users.js';
import type { AppServices } from './services.js';
import { registerRecoveryPage, registerStaticUi } from './static.js';
import type { TlsFiles } from './tls.js';

export interface AppDeps {
  config: Config;
  version: string;
  /** Without services only /api/health is served (tests). */
  services?: AppServices;
  /**
   * recovery: the database is too new for this app. Only /api/health ({ status: 'recovery' }), sign-in and
   * /api/backups* are served, plus a static recovery page. Needs services (created with schemaTooNew).
   */
  mode?: 'normal' | 'recovery';
  /** Built web UI folder (served with SPA fallback); null or missing serves no UI. */
  webDir?: string | null;
  /** Serve HTTPS with this key and certificate. */
  https?: TlsFiles | null;
  /** Log destination (default stdout). */
  logStream?: LogStream;
}

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const mode = deps.mode ?? 'normal';
  const app = Fastify({
    logger: loggerOptions(deps.config.logLevel, deps.logStream),
    trustProxy: deps.config.trustProxy,
    ...(deps.https ? { https: { key: deps.https.key, cert: deps.https.cert } } : {}),
  }) as unknown as FastifyInstance;
  registerErrorHandler(app);
  registerCsrfGuard(app, deps.config);
  // Every response (API, static UI, errors): never framed (clickjacking), never leaks the URL as a referrer.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', "frame-ancestors 'none'");
    reply.header('referrer-policy', 'no-referrer');
    return payload;
  });

  app.get('/api/health', async () => ({ status: mode === 'recovery' ? 'recovery' : 'ok', version: deps.version }));

  if (deps.services) {
    const services = deps.services;
    // During a restore the DB is about to be swapped: refuse API work until the process restarts.
    app.addHook('onRequest', async (req, reply) => {
      if (services.restarting && req.url.startsWith('/api/')) {
        return reply.code(503).header('retry-after', '30').send({ code: 'restarting', error: 'The app is restarting after a restore; try again shortly' });
      }
    });
    const guards = makeGuards(services.db);
    const ctx: RouteCtx = { config: deps.config, services, guards, version: deps.version };

    if (mode === 'recovery') {
      registerAuthRoutes(app, ctx, { invites: false });
      registerBackupRoutes(app, { ...ctx, guards: recoveryGuards(services, guards) });
      registerRecoveryPage(app);
      return app;
    }

    registerAuthRoutes(app, ctx);
    registerSetupRoutes(app, ctx);
    registerConnectionRoutes(app, ctx);
    registerMappingRoutes(app, ctx);
    registerReviewRoutes(app, ctx);
    registerSyncRoutes(app, ctx);
    registerLogRoutes(app, ctx);
    registerUserRoutes(app, ctx);
    registerSettingsRoutes(app, ctx);
    registerThemeRoutes(app, ctx);
    registerReportingRoutes(app, ctx);
    registerCompanionRoutes(app, ctx);
  }
  registerStaticUi(app, deps.webDir ?? null);

  return app;
}

/**
 * Recovery-mode guards: the normal owner/user checks while any user exists. With no users at all nobody can sign
 * in, so the backup routes refuse (403 recovery_requires_cli) and the CLI is the way back. If the users or sessions
 * tables cannot be read by this (older) app, the guard throws and the request fails with 500: nothing is opened up,
 * and the CLI is again the way back.
 */
function recoveryGuards(services: AppServices, guards: ReturnType<typeof makeGuards>): ReturnType<typeof makeGuards> {
  const noUsers = () => services.db.select({ n: sql<number>`count(*)` }).from(users).get()!.n === 0;
  const refuseIfNoUsers =
    (inner: Guard): Guard =>
    async (req, reply) => {
      if (noUsers()) {
        return void (await reply.code(403).send({
          code: 'recovery_requires_cli',
          error: 'No users exist; restore from the command line: pps list-backups / pps restore-backup <file>',
        }));
      }
      await inner(req, reply);
    };
  return {
    requireUser: refuseIfNoUsers(guards.requireUser),
    requireOwner: refuseIfNoUsers(guards.requireOwner),
    requireUserOrApiKey: refuseIfNoUsers(guards.requireUserOrApiKey),
  };
}
