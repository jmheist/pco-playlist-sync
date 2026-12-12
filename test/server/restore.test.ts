import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { basename, join } from 'node:path';
import { queryAudit } from '../../src/server/audit/audit.js';
import { createBackup, listBackups } from '../../src/server/backup/backup.js';
import { openDb } from '../../src/server/db/client.js';
import { restoreAndExit, type RestartRequest, type RestoreDeps } from '../../src/server/services.js';
import { createSettings } from '../../src/server/settings/settings.js';
import { makeTestDb, trackDb } from '../helpers/db.js';

const actor = { kind: 'user' as const, userId: 'u1' };

function quietLog() {
  return { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Runs restoreAndExit and resolves with the exit code. */
function run(db: Parameters<typeof restoreAndExit>[0], deps: Omit<RestoreDeps, 'exit'>, req: RestartRequest): Promise<number> {
  return new Promise((resolve) => restoreAndExit(db, { ...deps, exit: resolve }, req));
}

describe('restoreAndExit', () => {
  it('stops background work, takes a safety backup, swaps in the backup, audits in the restored DB, exits 0', async () => {
    const { db, dbPath, backupDir } = makeTestDb();
    createSettings(db).set('syncIntervalMinutes', 30, actor);
    const backup = createBackup(dbPath, backupDir, { schemaVersion: 1, appVersion: '0.0.0-test' });
    createSettings(db).set('syncIntervalMinutes', 90, actor);
    const beforeClose = vi.fn(() => expect(db.$client.open).toBe(true));
    const log = quietLog();

    expect(await run(db, { dbPath, backupDir, beforeClose, log }, { restoreFrom: backup, actor })).toBe(0);
    expect(beforeClose).toHaveBeenCalledTimes(1);
    expect(db.$client.open).toBe(false);

    const restored = trackDb(openDb(dbPath));
    expect(createSettings(restored).get('syncIntervalMinutes')).toBe(30);
    expect(queryAudit(restored, { action: 'backup.restored', limit: 5 }).items).toEqual([
      expect.objectContaining({ actor, targetId: basename(backup) }),
    ]);

    // The safety backup holds the pre-restore data and its name was logged.
    const safety = listBackups(backupDir).find((b) => b.appVersion.endsWith('-pre-restore'))!;
    expect(safety).toBeDefined();
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining(safety.file));
    const before = trackDb(openDb(safety.path));
    expect(createSettings(before).get('syncIntervalMinutes')).toBe(90);
  });

  it('defaults the safety backup folder to backups/ beside the DB', async () => {
    const { db, dbPath, backupDir } = makeTestDb();
    const backup = createBackup(dbPath, backupDir, { schemaVersion: 1, appVersion: '0.0.0-test' });
    expect(await run(db, { dbPath, log: quietLog() }, { restoreFrom: backup, actor })).toBe(0);
    expect(listBackups(join(dbPath, '..', 'backups')).some((b) => b.appVersion.endsWith('-pre-restore'))).toBe(true);
  });

  it('still exits 0 (with a warning) when the restored DB cannot take the audit entry', async () => {
    const { db, dbPath, dir } = makeTestDb();
    const old = join(dir, 'old.db');
    new Database(old).exec('CREATE TABLE something (x)').close(); // no audit_log table
    const log = quietLog();
    expect(await run(db, { dbPath, log }, { restoreFrom: old, actor })).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('could not record backup.restored'), expect.any(Error));
  });

  it('exits 1 without replacing anything if the backup is gone', async () => {
    const { db, dbPath } = makeTestDb();
    const log = quietLog();
    expect(await run(db, { dbPath, log }, { restoreFrom: `${dbPath}.missing`, actor: { kind: 'system' } })).toBe(1);
    expect(log.error).toHaveBeenCalledWith('Backup restore failed', expect.any(Error));
  });
});
