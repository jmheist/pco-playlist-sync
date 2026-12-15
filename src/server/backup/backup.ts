import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';

export interface BackupMeta {
  schemaVersion: number;
  appVersion: string;
}
export interface BackupInfo extends BackupMeta {
  file: string;
  path: string;
  createdAt: Date;
  sizeBytes: number;
}

const NAME_RE = /^app-(.+)-s(\d+)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/;

/** Consistent online snapshot via VACUUM INTO. Returns the backup file path. */
export function createBackup(dbPath: string, backupDir: string, meta: BackupMeta): string {
  mkdirSync(backupDir, { recursive: true });
  // ISO timestamp with ':' and '.' replaced so the name is valid on every filesystem.
  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(backupDir, `app-${meta.appVersion}-s${meta.schemaVersion}-${iso}.db`);
  const src = new Database(dbPath, { fileMustExist: true });
  try {
    src.prepare('VACUUM INTO ?').run(target);
  } finally {
    src.close();
  }
  return target;
}

export function listBackups(dir: string): BackupInfo[] {
  if (!existsSync(dir)) return [];
  const out: BackupInfo[] = [];
  for (const file of readdirSync(dir)) {
    const m = NAME_RE.exec(file);
    if (!m) continue;
    const [, appVersion, schemaVersion, stamp] = m;
    const createdAt = new Date(stamp!.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));
    const path = join(dir, file);
    out.push({
      file,
      path,
      appVersion: appVersion!,
      schemaVersion: Number(schemaVersion),
      createdAt,
      sizeBytes: statSync(path).size,
    });
  }
  return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** Replace the database file with a backup. The app's own connection must be closed first. */
export function restoreBackup(dbPath: string, backupFile: string): void {
  if (!existsSync(backupFile)) throw new Error(`Backup not found: ${basename(backupFile)}`);
  // Stale WAL/SHM files from the replaced database must not be replayed onto the restored one.
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  // Copy beside the target then rename, so a crash never leaves a half-written database.
  const tmp = `${dbPath}.tmp`;
  copyFileSync(backupFile, tmp);
  renameSync(tmp, dbPath);
}

export type BackupFileErrorCode = 'not_a_backup';

/** An uploaded file that cannot be used as a backup. */
export class BackupFileError extends Error {
  constructor(
    readonly code: BackupFileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BackupFileError';
  }
}

/**
 * A copy of the live database that is safe to hand out: no saved secrets and no login sessions. Written to a temp
 * file in tmpDir (the caller deletes it); the live database is only read.
 */
export function createDownloadBackup(dbPath: string, tmpDir: string, meta: BackupMeta): string {
  mkdirSync(tmpDir, { recursive: true });
  const target = join(tmpDir, `download-${meta.appVersion.replace(/[^\w.+-]/g, '_')}-s${meta.schemaVersion}-${randomUUID()}.db`);
  const src = new Database(dbPath, { fileMustExist: true });
  try {
    src.prepare('VACUUM INTO ?').run(target);
  } catch (e) {
    rmSync(target, { force: true });
    throw e;
  } finally {
    src.close();
  }
  try {
    const copy = new Database(target, { fileMustExist: true });
    try {
      copy.exec('DELETE FROM secrets; DELETE FROM sessions;');
      copy.exec('VACUUM'); // drops the deleted rows' pages so nothing recoverable stays in the file
    } finally {
      copy.close();
    }
  } catch (e) {
    rmSync(target, { force: true });
    throw e;
  }
  return target;
}

/** Reads the schema and app version a backup file was written by. Throws BackupFileError('not_a_backup'). */
export function inspectBackupFile(path: string): { schemaVersion: number; appVersion: string } {
  const notBackup = () => new BackupFileError('not_a_backup', 'That file is not a backup from this app.');
  let db: Database.Database | null = null;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    const row = db.prepare('SELECT schema_version, app_version FROM schema_meta WHERE id = 1').get() as
      | { schema_version: unknown; app_version: unknown }
      | undefined;
    if (!row || typeof row.schema_version !== 'number' || !Number.isInteger(row.schema_version) || row.schema_version < 1) {
      throw notBackup();
    }
    if (typeof row.app_version !== 'string' || row.app_version.length === 0) throw notBackup();
    return { schemaVersion: row.schema_version, appVersion: row.app_version };
  } catch (e) {
    if (e instanceof BackupFileError) throw e;
    throw notBackup();
  } finally {
    db?.close();
  }
}

/** Removes leftover temp files (a crash mid-download or upload) older than an hour. */
export function sweepTmpDir(tmpDir: string, now: number = Date.now()): void {
  if (!existsSync(tmpDir)) return;
  for (const f of readdirSync(tmpDir)) {
    const p = join(tmpDir, f);
    try {
      if (now - statSync(p).mtimeMs > 3_600_000) rmSync(p, { force: true });
    } catch {
      /* gone already */
    }
  }
}

/** Moves a checked upload into the backups folder under a name listBackups accepts. Returns the new file name. */
export function adoptUploadedBackup(tmpPath: string, backupDir: string, meta: BackupMeta): string {
  mkdirSync(backupDir, { recursive: true });
  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const version = meta.appVersion.replace(/[^\w.+-]/g, '_');
  const file = `app-${version}-uploaded-s${meta.schemaVersion}-${iso}.db`;
  renameSync(tmpPath, join(backupDir, file));
  return file;
}
