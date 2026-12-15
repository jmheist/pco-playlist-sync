import type { FastifyInstance } from 'fastify';
import { createReadStream, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { normalizeSkipWords, SkipWordsError } from '../../shared/planSkip.js';
import { createApiKey, listApiKeys, revokeApiKey } from '../auth/apiKeys.js';
import { audit } from '../audit/audit.js';
import { adoptUploadedBackup, createDownloadBackup, listBackups, sweepTmpDir } from '../backup/backup.js';
import { SCHEMA_VERSION } from '../db/migrate.js';
import { localDay } from '../planning/setlist.js';
import { SETTING_SCHEMAS, type SettingKey, type SettingsMap } from '../settings/settings.js';
import { syncAll } from '../sync/runner.js';
import { checkForUpdate } from '../updates/check.js';
import { backupTmpDir, MAX_BACKUP_UPLOAD_BYTES, receiveBackupUpload, registerUploadParser } from './backupFile.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';
import { triggerFor } from './sync.js';

/** Settings an admin may change here (setupComplete belongs to the setup flow). No secrets live in settings. */
const EDITABLE = [
  'syncIntervalMinutes',
  'matchThreshold',
  'closeCallMargin',
  'logRetentionDays',
  'orgTimeZone',
  'updateChannel',
  'skipWords',
] as const satisfies readonly SettingKey[];

const patchSchema = z
  .object(Object.fromEntries(EDITABLE.map((k) => [k, SETTING_SCHEMAS[k].optional()])) as {
    [K in (typeof EDITABLE)[number]]: z.ZodOptional<(typeof SETTING_SCHEMAS)[K]>;
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });

const apiKeyCreate = z.object({ name: z.string().trim().min(1).max(100) });
const idParams = z.object({ id: z.string().min(1).max(64) });
const fileParams = z.object({ file: z.string().min(1).max(255) });
const restoreBody = z.object({ confirm: z.boolean().optional() }).strict();

export function registerSettingsRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { db, settings } = s;
  const { requireUser } = ctx.guards;

  const current = () =>
    Object.fromEntries([...EDITABLE, 'setupComplete' as const].map((k) => [k, settings.get(k)])) as Pick<
      SettingsMap,
      (typeof EDITABLE)[number] | 'setupComplete'
    >;

  app.get('/api/settings', { preHandler: requireUser }, async () => current());

  // Validates the whole body first, then stores each changed key (each audited as settings.changed).
  app.patch('/api/settings', { preHandler: requireUser }, async (req) => {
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
    const body = patchSchema.parse(raw);
    let skipWordsChanged = false;
    for (const k of EDITABLE) {
      const v = body[k];
      if (v !== undefined && JSON.stringify(v) !== JSON.stringify(settings.get(k))) {
        settings.set(k, v as never, req.actor!);
        if (k === 'skipWords') skipWordsChanged = true;
      }
    }
    // Skip words change what every setlist and songbook follows: sync in the background, answer now.
    if (skipWordsChanged && s.pcoConnected()) {
      syncAll(s.syncCtx(), triggerFor(req), req.actor!).catch((e: unknown) => req.log.error({ err: e }, 'Sync after a skip words change failed'));
    }
    return current();
  });

  // ---- API keys (for Bitfocus Companion etc.) ----

  // Never includes the key or its hash.
  app.get('/api/api-keys', { preHandler: requireUser }, async () => listApiKeys(db));

  // The plaintext key is returned once.
  app.post('/api/api-keys', { preHandler: requireUser }, async (req, reply) => {
    const { name } = apiKeyCreate.parse(req.body);
    const { id, key } = createApiKey(db, req.actor!, name);
    return reply.code(201).send({ id, name, prefix: key.slice(0, 8), key });
  });

  app.delete('/api/api-keys/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    revokeApiKey(db, req.actor!, id, s.now());
    return reply.code(204).send();
  });

  registerBackupRoutes(app, ctx);

  // ---- Update check ----

  app.get('/api/updates', { preHandler: requireUser }, async () => {
    const channel = settings.get('updateChannel');
    const info = await checkForUpdate(ctx.version, channel, s.fetch, {
      now: () => s.now(),
      ...(s.updateRepo ? { repo: s.updateRepo } : {}),
    });
    return { current: ctx.version, channel, update: info };
  });
}

/** Backup list and restore. Also served in recovery mode (database too new for this app). */
export function registerBackupRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const s = ctx.services;
  const { requireUser, requireOwner } = ctx.guards;
  const backupDir = join(ctx.config.dataDir, 'backups');

  app.get('/api/backups', { preHandler: requireUser }, async () =>
    listBackups(backupDir).map((b) => ({
      file: b.file,
      appVersion: b.appVersion,
      schemaVersion: b.schemaVersion,
      createdAt: b.createdAt,
      sizeBytes: b.sizeBytes,
    })),
  );

  /** Owner only. A data-only copy of the database: no saved keys, no login sessions. Deleted after it is sent. */
  app.get('/api/backups/download', { preHandler: requireOwner }, async (req, reply) => {
    const tmpDir = backupTmpDir(ctx);
    sweepTmpDir(tmpDir);
    const path = createDownloadBackup(join(ctx.config.dataDir, 'app.db'), tmpDir, {
      schemaVersion: SCHEMA_VERSION,
      appVersion: ctx.version,
    });
    const stream = createReadStream(path);
    stream.on('close', () => rmSync(path, { force: true }));
    const filename = `pco-playlist-sync-backup-${localDay(s.now(), s.settings.get('orgTimeZone'))}.db`;
    audit(s.db, { actor: req.actor!, action: 'backup.downloaded', targetType: 'backup', targetId: filename });
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .send(stream);
  });

  // The raw-bytes parser lives in this scope only; every other route keeps JSON-only bodies.
  app.register(async (scope) => {
    registerUploadParser(scope);
    /** Owner only. Checks and files an uploaded backup; restoring it is then the normal restore call. */
    scope.post('/api/backups/upload', { preHandler: requireOwner, bodyLimit: MAX_BACKUP_UPLOAD_BYTES }, async (req) => {
      const { tmpPath, meta } = await receiveBackupUpload(req, ctx);
      try {
        return { file: adoptUploadedBackup(tmpPath, backupDir, meta) };
      } catch (e) {
        rmSync(tmpPath, { force: true });
        throw e;
      }
    });
  });

  /**
   * Owner only. The file must be one GET /backups lists (no paths). Needs { confirm: true } unless the app is in
   * "schema too new" mode. Answers 202, then (restartApp) takes a safety backup, restores and exits; Docker
   * restarts the app on the restored DB.
   */
  app.post('/api/backups/:file/restore', { preHandler: requireOwner }, async (req, reply) => {
    const { file } = fileParams.parse(req.params);
    const { confirm } = restoreBody.parse(req.body ?? {});
    if (s.restarting) throw new ApiError(409, 'restart_in_progress', 'A restore is already in progress');
    const backup = listBackups(backupDir).find((b) => b.file === file);
    if (!backup) throw new ApiError(404, 'not_found', 'Backup not found');
    if (!s.schemaTooNew && confirm !== true) {
      throw new ApiError(400, 'confirm_required', 'Restoring replaces all current data; send { "confirm": true }');
    }
    // From here every other /api request gets 503 until the process exits. backup.restored is recorded in the
    // restored database by restartApp (an entry here would be replaced by the restore anyway).
    s.restarting = true;
    try {
      s.restartApp({ restoreFrom: backup.path, actor: req.actor! });
    } catch (e) {
      s.restarting = false;
      req.log.error({ err: e }, 'Could not start the restore');
      throw new ApiError(500, 'restore_failed', 'Could not start the restore');
    }
    return reply.code(202).send({ restoring: backup.file, restarting: true });
  });
}
