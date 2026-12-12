import { copyFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../../../src/server/db/client.js';
import { migrate } from '../../../src/server/db/migrate.js';
import { makeTempDir, makeTestDb, trackDb } from '../../helpers/db.js';

describe('makeTestDb with TEST_DB_TEMPLATE', () => {
  afterEach(() => {
    delete process.env.TEST_DB_TEMPLATE;
  });

  it('copies the template instead of migrating', () => {
    const t = makeTempDir();
    const src = trackDb(openDb(t.dbPath));
    migrate(src, { appVersion: 'template', backupDir: t.backupDir });
    src.$client.exec("UPDATE schema_meta SET app_version = 'from-template'");
    src.$client.pragma('wal_checkpoint(TRUNCATE)');
    src.$client.close();
    const template = `${t.dir}/template.db`;
    copyFileSync(t.dbPath, template);

    process.env.TEST_DB_TEMPLATE = template;
    const { db } = makeTestDb();
    const row = db.$client.prepare('SELECT app_version FROM schema_meta').get() as { app_version: string };
    expect(row.app_version).toBe('from-template');
  });

  it('migrates normally when unset', () => {
    const { db } = makeTestDb();
    const row = db.$client.prepare('SELECT app_version FROM schema_meta').get() as { app_version: string };
    expect(row.app_version).toBe('0.0.0-test');
  });
});
