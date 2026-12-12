import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackup, listBackups } from '../backup/backup.js';
import type { Db } from './client.js';

// src/server/db and dist/server/db are both three levels below the project root.
export const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../migrations');

export interface MigrateResult {
  from: number;
  to: number;
  backupPath: string | null;
}
export type CompatResult = { ok: true } | { ok: false; dbVersion: number; compatFloor: number };

function listMigrationFiles(dir: string): { n: number; file: string }[] {
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort()
    .map((file) => ({ n: Number(file.slice(0, 4)), file }));
  files.forEach((f, i) => {
    if (f.n !== i + 1) throw new Error(`Migration numbering must be sequential from 0001; found ${f.file}`);
  });
  return files;
}

function readCompat(dir: string): Record<string, number> {
  return JSON.parse(readFileSync(join(dir, 'compat.json'), 'utf8')) as Record<string, number>;
}

/** Compat floor after applying migrations 1..version: last explicit entry wins, otherwise unchanged. */
export function compatFloorAt(version: number, dir = DEFAULT_MIGRATIONS_DIR): number {
  const compat = readCompat(dir);
  let floor = 1;
  for (let n = 1; n <= version; n++) {
    const v = compat[String(n)];
    if (v !== undefined) floor = v;
  }
  return floor;
}

/** The schema version the migrations in `dir` produce. */
export function schemaVersionIn(dir: string): number {
  return listMigrationFiles(dir).length;
}

export const SCHEMA_VERSION: number = schemaVersionIn(DEFAULT_MIGRATIONS_DIR);

interface MetaRow {
  schema_version: number;
  compat_floor: number;
  app_version: string;
}

function readMeta(db: Db): MetaRow | null {
  const hasTable = db.$client
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get();
  if (!hasTable) return null;
  return (
    (db.$client
      .prepare('SELECT schema_version, compat_floor, app_version FROM schema_meta WHERE id = 1')
      .get() as MetaRow | undefined) ?? null
  );
}

/** The DB's recorded schema version (0 for an empty database). */
export function dbSchemaVersion(db: Db): number {
  return readMeta(db)?.schema_version ?? 0;
}

export function checkCompat(db: Db, schemaVersion: number = SCHEMA_VERSION): CompatResult {
  const meta = readMeta(db);
  if (!meta) return { ok: true };
  if (meta.schema_version <= schemaVersion || meta.compat_floor <= schemaVersion) return { ok: true };
  return { ok: false, dbVersion: meta.schema_version, compatFloor: meta.compat_floor };
}

export function migrate(
  db: Db,
  opts: { appVersion: string; backupDir: string; migrationsDir?: string },
): MigrateResult {
  const dir = opts.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const files = listMigrationFiles(dir);
  const target = files.length;
  const sqlite = db.$client;
  const meta = readMeta(db);
  const from = meta?.schema_version ?? 0;

  if (from > target) {
    throw new Error(`Database schema ${from} is newer than this app (${target}); check compatibility first.`);
  }

  let backupPath: string | null = null;
  if (from > 0 && from < target) {
    const label = { schemaVersion: from, appVersion: meta?.app_version ?? opts.appVersion };
    backupPath = reusableBackup(sqlite.name, opts.backupDir, label) ?? createBackup(sqlite.name, opts.backupDir, label);
  }

  const floor = compatFloorAt(target, dir);
  const apply = sqlite.transaction(() => {
    for (const { n, file } of files.filter((f) => f.n > from)) {
      const statements = readFileSync(join(dir, file), 'utf8').split('--> statement-breakpoint');
      for (const stmt of statements) if (stmt.trim()) sqlite.exec(stmt);
      if (n === 1) {
        sqlite
          .prepare('INSERT INTO schema_meta (id, schema_version, compat_floor, app_version) VALUES (1, 1, 1, ?)')
          .run(opts.appVersion);
      } else {
        sqlite.prepare('UPDATE schema_meta SET schema_version = ? WHERE id = 1').run(n);
      }
    }
    sqlite
      .prepare('UPDATE schema_meta SET schema_version = ?, compat_floor = ?, app_version = ? WHERE id = 1')
      .run(target, floor, opts.appVersion);
  });
  try {
    apply();
  } catch (e) {
    // The transaction rolled back: schema and data are as they were.
    const backup = backupPath ? `A backup was saved at ${backupPath}.` : 'No backup was needed (the database was empty).';
    throw new Error(
      `Database upgrade from schema ${from} to ${target} failed; the database was not changed. ${backup} ` +
        `To roll back, run the previous version. Cause: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    );
  }

  return { from, to: target, backupPath };
}

/**
 * Last time the database's content was written: the main file, or its WAL when that holds frames (opening a WAL
 * database creates an empty -wal file, which says nothing about writes).
 */
function lastWrite(dbPath: string): number {
  let t = statSync(dbPath).mtimeMs;
  try {
    const wal = statSync(`${dbPath}-wal`);
    if (wal.size > 0) t = Math.max(t, wal.mtimeMs);
  } catch {
    // no WAL file
  }
  return t;
}

/**
 * An existing pre-migration backup with the same schema and app version taken after the database was last written
 * (so it holds the same data), e.g. from an earlier failed attempt. Reusing it stops a crash-looping container
 * from filling the disk with identical backups. Any doubt (a later write) means a fresh backup.
 */
function reusableBackup(dbPath: string, backupDir: string, label: { schemaVersion: number; appVersion: string }): string | null {
  // Backup names carry whole milliseconds; compare at that resolution.
  const written = Math.floor(lastWrite(dbPath));
  const hit = listBackups(backupDir).find(
    (b) => b.schemaVersion === label.schemaVersion && b.appVersion === label.appVersion && b.createdAt.getTime() >= written,
  );
  return hit?.path ?? null;
}
