import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listBackups, restoreBackup, createBackup } from '../../../src/server/backup/backup.js';
import { openDb } from '../../../src/server/db/client.js';
import { checkCompat, migrate, SCHEMA_VERSION } from '../../../src/server/db/migrate.js';
import { makeTempDir, trackDb } from '../../helpers/db.js';

function metaRow(db: ReturnType<typeof openDb>) {
  return db.$client.prepare('SELECT * FROM schema_meta').get() as {
    schema_version: number;
    compat_floor: number;
    app_version: string;
  };
}

/** Two tiny migrations in a temp dir so version transitions can be tested. */
function fakeMigrations(root: string, compat: Record<string, number>, count = 2): string {
  const dir = join(root, 'migrations');
  mkdirSync(dir);
  writeFileSync(join(dir, '0001_init.sql'), 'CREATE TABLE schema_meta (id integer PRIMARY KEY, schema_version integer NOT NULL, compat_floor integer NOT NULL, app_version text NOT NULL);--> statement-breakpoint\nCREATE TABLE t (a text);');
  if (count >= 2) writeFileSync(join(dir, '0002_add.sql'), 'ALTER TABLE t ADD COLUMN b text;');
  writeFileSync(join(dir, 'compat.json'), JSON.stringify(compat));
  return dir;
}

describe('migrate', () => {
  it('migrate on empty db creates schema_meta at SCHEMA_VERSION and takes no backup', () => {
    const t = makeTempDir();
    const db = trackDb(openDb(t.dbPath));
    const res = migrate(db, { appVersion: '1.2.3', backupDir: t.backupDir });
    expect(res).toEqual({ from: 0, to: SCHEMA_VERSION, backupPath: null });
    const meta = metaRow(db);
    expect(meta.schema_version).toBe(SCHEMA_VERSION);
    expect(meta.app_version).toBe('1.2.3');
    expect(readdirSync(t.backupDir)).toEqual([]);
    expect(db.$client.pragma('journal_mode', { simple: true })).toBe('wal');
    // real schema is present
    const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((x) => x.name)).toEqual(
      expect.arrayContaining(['mappings', 'song_matches', 'audit_log', 'sync_runs', 'users', 'api_keys']),
    );
  });

  it('migrate on db at older version writes a backup before applying', () => {
    const t = makeTempDir();
    const mdir = fakeMigrations(t.dir, { '1': 1, '2': 1 }, 1);
    const db = trackDb(openDb(t.dbPath));
    migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir });
    db.$client.exec("INSERT INTO t (a) VALUES ('keep')");
    writeFileSync(join(mdir, '0002_add.sql'), 'ALTER TABLE t ADD COLUMN b text;');
    const res = migrate(db, { appVersion: '1.1.0', backupDir: t.backupDir, migrationsDir: mdir });
    expect(res.from).toBe(1);
    expect(res.to).toBe(2);
    expect(res.backupPath).not.toBeNull();
    const backups = listBackups(t.backupDir);
    expect(backups).toHaveLength(1);
    expect(backups[0]!.file).toMatch(/^app-1\.0\.0-s1-.*\.db$/);
    expect(backups[0]!.schemaVersion).toBe(1);
    expect(metaRow(db).schema_version).toBe(2);
    const backupDb = trackDb(openDb(backups[0]!.path));
    expect(backupDb.$client.prepare("SELECT count(*) c FROM pragma_table_info('t')").get()).toEqual({ c: 1 });
  });

  it('rolls back a failing migration atomically but keeps the pre-migration backup', () => {
    const t = makeTempDir();
    const mdir = fakeMigrations(t.dir, { '1': 1, '2': 1 }, 1);
    const db = trackDb(openDb(t.dbPath));
    migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir });
    writeFileSync(
      join(mdir, '0002_bad.sql'),
      'CREATE TABLE partial (x text);--> statement-breakpoint\nTHIS IS NOT SQL;',
    );
    expect(() => migrate(db, { appVersion: '1.1.0', backupDir: t.backupDir, migrationsDir: mdir })).toThrow();
    expect(metaRow(db).schema_version).toBe(1);
    expect(db.$client.prepare("SELECT 1 FROM sqlite_master WHERE name = 'partial'").get()).toBeUndefined();
    expect(listBackups(t.backupDir)).toHaveLength(1);
  });

  it('records the cumulative compat floor from compat.json', () => {
    const t = makeTempDir();
    const mdir = fakeMigrations(t.dir, { '1': 1, '2': 2 });
    const db = trackDb(openDb(t.dbPath));
    migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir });
    expect(metaRow(db).compat_floor).toBe(2);
  });
});

describe('migration 0003 (plans and skipping)', () => {
  it('migrates a schema-2 database to 3 and cascades mapping_skip with its mapping', () => {
    const t = makeTempDir();
    const mdir = join(t.dir, 'm2');
    cpSync('migrations', mdir, { recursive: true });
    rmSync(join(mdir, '0003_plans_and_skipping.sql'));
    rmSync(join(mdir, '0004_playlist_description.sql'));
    rmSync(join(mdir, '0005_sync_item_error_kind.sql'));
    const db = trackDb(openDb(t.dbPath));
    expect(migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir }).to).toBe(2);
    db.$client
      .prepare("INSERT INTO mappings (id, type, name, spotify_playlist_id) VALUES ('m1', 'plan', 'n', 'sp')")
      .run();
    const res = migrate(db, { appVersion: '1.1.0', backupDir: t.backupDir });
    expect(res).toMatchObject({ from: 2, to: SCHEMA_VERSION });
    expect(metaRow(db).compat_floor).toBe(1);
    const cols = db.$client.prepare("SELECT name FROM pragma_table_info('mappings')").all() as { name: string }[];
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining(['plan_ids_json', 'skip_words_json']));
    db.$client.prepare("INSERT INTO mapping_skip (mapping_id, plan_id, skipped_at) VALUES ('m1', 'p1', 1)").run();
    db.$client.prepare("DELETE FROM mappings WHERE id = 'm1'").run();
    expect(db.$client.prepare('SELECT count(*) c FROM mapping_skip').get()).toEqual({ c: 0 });
  });
});

describe('migration 0004 (playlist descriptions)', () => {
  it('adds the two description columns, empty for existing playlists, without raising the compat floor', () => {
    const t = makeTempDir();
    const mdir = join(t.dir, 'm3');
    cpSync('migrations', mdir, { recursive: true });
    rmSync(join(mdir, '0004_playlist_description.sql'));
    rmSync(join(mdir, '0005_sync_item_error_kind.sql'));
    const db = trackDb(openDb(t.dbPath));
    expect(migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir }).to).toBe(3);
    db.$client
      .prepare("INSERT INTO mappings (id, type, name, spotify_playlist_id) VALUES ('m1', 'setlist', 'n', 'sp')")
      .run();
    expect(migrate(db, { appVersion: '1.1.0', backupDir: t.backupDir })).toMatchObject({ from: 3, to: SCHEMA_VERSION });
    expect(metaRow(db).compat_floor).toBe(1);
    expect(db.$client.prepare("SELECT description_template d, description_last_set l FROM mappings WHERE id = 'm1'").get()).toEqual({ d: null, l: null });
  });
});

describe('migration 0005 (sync item error kind)', () => {
  it('adds a nullable error_kind to sync_run_items without raising the compat floor', () => {
    const t = makeTempDir();
    const mdir = join(t.dir, 'm4');
    cpSync('migrations', mdir, { recursive: true });
    rmSync(join(mdir, '0005_sync_item_error_kind.sql'));
    const db = trackDb(openDb(t.dbPath));
    expect(migrate(db, { appVersion: '1.0.0', backupDir: t.backupDir, migrationsDir: mdir }).to).toBe(4);
    db.$client.prepare("INSERT INTO sync_runs (id, trigger, started_at, status) VALUES ('r1', 'manual', 1, 'ok')").run();
    db.$client.prepare("INSERT INTO sync_run_items (id, run_id, result) VALUES ('i1', 'r1', 'error')").run();
    expect(migrate(db, { appVersion: '1.1.0', backupDir: t.backupDir })).toMatchObject({ from: 4, to: 5 });
    expect(metaRow(db).compat_floor).toBe(1);
    expect(db.$client.prepare("SELECT error_kind k FROM sync_run_items WHERE id = 'i1'").get()).toEqual({ k: null });
  });
});

describe('checkCompat', () => {
  function dbAt(schemaVersion: number, compatFloor: number) {
    const t = makeTempDir();
    const db = trackDb(openDb(t.dbPath));
    db.$client.exec(
      'CREATE TABLE schema_meta (id integer PRIMARY KEY, schema_version integer NOT NULL, compat_floor integer NOT NULL, app_version text NOT NULL)',
    );
    db.$client
      .prepare("INSERT INTO schema_meta VALUES (1, ?, ?, 'x')")
      .run(schemaVersion, compatFloor);
    return db;
  }

  it('checkCompat refuses when db is newer and compat_floor > SCHEMA_VERSION', () => {
    const db = dbAt(SCHEMA_VERSION + 2, SCHEMA_VERSION + 1);
    expect(checkCompat(db)).toEqual({
      ok: false,
      dbVersion: SCHEMA_VERSION + 2,
      compatFloor: SCHEMA_VERSION + 1,
    });
  });

  it('checkCompat allows db one version newer when compat_floor <= SCHEMA_VERSION', () => {
    const db = dbAt(SCHEMA_VERSION + 1, SCHEMA_VERSION);
    expect(checkCompat(db)).toEqual({ ok: true });
  });

  it('allows equal/older versions and a db with no schema_meta yet', () => {
    expect(checkCompat(dbAt(SCHEMA_VERSION, SCHEMA_VERSION))).toEqual({ ok: true });
    const t = makeTempDir();
    expect(checkCompat(trackDb(openDb(t.dbPath)))).toEqual({ ok: true });
  });
});

describe('backups', () => {
  it('restoreBackup replaces db contents', () => {
    const t = makeTempDir();
    const db = openDb(t.dbPath);
    db.$client.exec('CREATE TABLE t (a text); INSERT INTO t VALUES (\'before\')');
    const backup = createBackup(t.dbPath, t.backupDir, { schemaVersion: 1, appVersion: '1.0.0-beta.2' });
    expect(listBackups(t.backupDir)[0]).toMatchObject({ appVersion: '1.0.0-beta.2', schemaVersion: 1, path: backup });
    db.$client.exec("DELETE FROM t; INSERT INTO t VALUES ('after')");
    db.$client.close();

    restoreBackup(t.dbPath, backup);
    const restored = trackDb(openDb(t.dbPath));
    expect(restored.$client.prepare('SELECT a FROM t').all()).toEqual([{ a: 'before' }]);
  });
});
