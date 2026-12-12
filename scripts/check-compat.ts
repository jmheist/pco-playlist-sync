// Usage: tsx scripts/check-compat.ts <previousSchemaVersion>
// Fails when this release's final compat floor is above the previous release's schema version,
// i.e. when the previous release could not run against the migrated database (breaks one-version rollback).
import { compatFloorAt, SCHEMA_VERSION } from '../src/server/db/migrate.js';

const previous = Number(process.argv[2]);
if (!Number.isInteger(previous) || previous < 0) {
  console.error('Usage: check-compat <previousSchemaVersion>');
  process.exit(2);
}
const floor = compatFloorAt(SCHEMA_VERSION);
if (floor > previous) {
  console.error(`compat floor ${floor} is above previous release schema version ${previous}: rollback would break`);
  process.exit(1);
}
console.log(`ok: schema ${SCHEMA_VERSION}, compat floor ${floor}, previous release schema ${previous}`);
