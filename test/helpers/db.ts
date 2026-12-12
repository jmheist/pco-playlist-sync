import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { openDb, type Db } from '../../src/server/db/client.js';
import { migrate } from '../../src/server/db/migrate.js';

export interface TempDb {
  db: Db;
  dir: string;
  dbPath: string;
  backupDir: string;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** Fresh temp dir (removed after each test). Registers the DB, if opened, to be closed first. */
export function makeTempDir(): { dir: string; dbPath: string; backupDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pco-sync-test-'));
  const backupDir = join(dir, 'backups');
  mkdirSync(backupDir);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, dbPath: join(dir, 'app.db'), backupDir };
}

/**
 * Opens a fresh, fully migrated DB in a temp dir. When TEST_DB_TEMPLATE names a SQLite file, that file is copied
 * instead of running this tree's migrations (CI uses it to run the previous release's tests against a database
 * migrated by the new release's migrations).
 */
export function makeTestDb(): TempDb {
  const t = makeTempDir();
  const template = process.env.TEST_DB_TEMPLATE;
  if (template) copyFileSync(template, t.dbPath);
  const db = openDb(t.dbPath);
  cleanups.push(() => {
    if (db.$client.open) db.$client.close();
  });
  if (!template) migrate(db, { appVersion: '0.0.0-test', backupDir: t.backupDir });
  return { db, ...t };
}

export function trackDb(db: Db): Db {
  cleanups.push(() => {
    if (db.$client.open) db.$client.close();
  });
  return db;
}
