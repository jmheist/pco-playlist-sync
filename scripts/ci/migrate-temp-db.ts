// Usage: tsx scripts/ci/migrate-temp-db.ts <output-db-path>
// Applies this tree's migrations to a new SQLite file. CI hands the file to the previous release's tests
// (TEST_DB_TEMPLATE) to prove the old code still works on the new schema.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../src/server/db/client.js';
import { migrate } from '../../src/server/db/migrate.js';

const out = process.argv[2];
if (!out) {
  console.error('Usage: migrate-temp-db <output-db-path>');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'pps-migrate-'));
try {
  const db = openDb(out);
  migrate(db, { appVersion: '0.0.0-compat', backupDir: work });
  db.$client.pragma('wal_checkpoint(TRUNCATE)');
  db.$client.close();
  console.log(`migrated ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
