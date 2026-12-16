import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { createOwner } from '../auth/users.js';
import { adoptUploadedBackup } from '../backup/backup.js';
import { users } from '../db/schema.js';
import { backupDirOf, MAX_BACKUP_UPLOAD_BYTES, receiveBackupUpload, registerUploadParser } from './backupFile.js';
import { credentialsSchema, publicUser, signIn } from './auth.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

const completeBody = z.object({ reportingEnabled: z.boolean().optional() }).strict();

export function registerSetupRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { db, settings, secrets } = ctx.services;
  const userCount = () => db.select({ n: sql<number>`count(*)` }).from(users).get()!.n;
  const spotifyConnected = () => secrets.get('spotify.refreshToken') !== null;

  app.get('/api/setup/status', async () => ({
    needsOwner: userCount() === 0,
    pcoConnected: ctx.services.pcoConnected(),
    spotifyConnected: spotifyConnected(),
    setupComplete: settings.get('setupComplete'),
  }));

  app.post('/api/setup/owner', async (req, reply) => {
    if (userCount() > 0) throw new ApiError(403, 'owner_exists', 'Setup has already created an owner');
    const { email, password } = credentialsSchema.parse(req.body);
    const user = createOwner(db, email, password); // re-checks inside a transaction; throws owner_exists (403)
    signIn(ctx, req, reply, user);
    return reply.code(201).send(publicUser(user));
  });

  // A fresh install can start from a backup file instead of creating an owner. Only until someone exists.
  app.register(async (scope) => {
    registerUploadParser(scope);
    scope.post('/api/setup/restore', { bodyLimit: MAX_BACKUP_UPLOAD_BYTES }, async (req, reply) => {
      if (userCount() > 0) throw new ApiError(403, 'owner_exists', 'Setup has already created an owner');
      const s = ctx.services;
      if (s.restarting) throw new ApiError(409, 'restart_in_progress', 'A restore is already in progress');
      const { tmpPath, meta } = await receiveBackupUpload(req, ctx, { requireOwner: true });
      let restoreFrom: string;
      try {
        if (userCount() > 0) throw new ApiError(403, 'owner_exists', 'Setup has already created an owner');
        if (s.restarting) throw new ApiError(409, 'restart_in_progress', 'A restore is already in progress');
        restoreFrom = join(backupDirOf(ctx), adoptUploadedBackup(tmpPath, backupDirOf(ctx), meta));
      } catch (e) {
        rmSync(tmpPath, { force: true });
        throw e;
      }
      s.restarting = true;
      try {
        s.restartApp({ restoreFrom, actor: { kind: 'system' } });
      } catch (e) {
        s.restarting = false;
        rmSync(restoreFrom, { force: true });
        req.log.error({ err: e }, 'Could not start the restore');
        throw new ApiError(500, 'restore_failed', 'Could not start the restore');
      }
      return reply.code(202).send({ restarting: true });
    });
  });

  // Not in the original plan: the wizard's last step marks setup done (it can map as many playlists as it likes first).
  app.post('/api/setup/complete', { preHandler: ctx.guards.requireUser }, async (req) => {
    const body = completeBody.parse(req.body ?? {});
    if (!ctx.services.pcoConnected() || !spotifyConnected()) {
      throw new ApiError(409, 'setup_incomplete', 'Connect Planning Center and Spotify first');
    }
    // First completion only, and only when the body carries a choice (the wizard sends one only after showing the
    // notice). No body leaves both untouched so the Playlists banner covers it. A later call must never flip an
    // earlier opt-out back on. Not when reporting is forced off.
    if (!settings.get('setupComplete')) {
      if (!ctx.config.reportingForcedOff && body.reportingEnabled !== undefined) {
        settings.set('reportingEnabled', body.reportingEnabled, req.actor!);
        settings.set('reportingNoticeSeen', true, req.actor!);
      }
      settings.set('setupComplete', true, req.actor!);
    }
    return { setupComplete: true };
  });
}
