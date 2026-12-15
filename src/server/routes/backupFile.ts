import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BackupFileError, inspectBackupFile, sweepTmpDir, type BackupMeta } from '../backup/backup.js';
import { SCHEMA_VERSION } from '../db/migrate.js';
import type { RouteCtx } from './context.js';
import { ApiError } from './errors.js';

export const MAX_BACKUP_UPLOAD_BYTES = 200 * 1024 * 1024;

export const backupTmpDir = (ctx: RouteCtx) => join(ctx.config.dataDir, 'tmp');
export const backupDirOf = (ctx: RouteCtx) => join(ctx.config.dataDir, 'backups');

/**
 * Registers the raw-bytes parser on this (encapsulated) scope only. The body is left as the request stream so a
 * large file is written to disk as it arrives instead of being held in memory.
 */
export function registerUploadParser(scope: FastifyInstance): void {
  scope.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
}

/**
 * Writes the request body to a temp file (never more than the limit), checks it is a backup this app can read, and
 * returns the temp path. Every failure removes the temp file first. The caller owns the file after success.
 */
export async function receiveBackupUpload(
  req: FastifyRequest,
  ctx: RouteCtx,
  opts: { requireOwner?: boolean } = {},
): Promise<{ tmpPath: string; meta: BackupMeta }> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BACKUP_UPLOAD_BYTES) throw tooLarge();
  const body = req.body as Readable | undefined;
  if (!body || typeof body.pipe !== 'function') throw notABackup();

  const tmpDir = backupTmpDir(ctx);
  mkdirSync(tmpDir, { recursive: true });
  sweepTmpDir(tmpDir);
  const tmpPath = join(tmpDir, `upload-${randomUUID()}.db`);
  let seen = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > MAX_BACKUP_UPLOAD_BYTES) cb(tooLarge());
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(body, limit, createWriteStream(tmpPath, { flags: 'wx' }));
    if (seen === 0) throw notABackup();
    const meta = inspectBackupFile(tmpPath, opts);
    if (meta.schemaVersion > SCHEMA_VERSION) {
      throw new ApiError(409, 'backup_too_new', 'This backup is from a newer version of the app. Update this install first.');
    }
    return { tmpPath, meta };
  } catch (e) {
    rmSync(tmpPath, { force: true });
    if (e instanceof BackupFileError) throw new ApiError(400, 'not_a_backup', e.message);
    throw e;
  }
}

const tooLarge = () => new ApiError(413, 'too_large', 'That file is too large to be a backup (the limit is 200 MB).');
const notABackup = () => new ApiError(400, 'not_a_backup', 'That file is not a backup from this app.');
