import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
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
