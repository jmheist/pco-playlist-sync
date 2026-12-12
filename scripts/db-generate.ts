// Regenerates migrations/0001_init.sql from src/server/db/schema.ts.
// Only valid until the first release; after that, add new numbered migration files instead
// (see CONTRIBUTING.md, "Database migrations") and register any compat floor bump in migrations/compat.json.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const out = 'tmpdata/drizzle-out';
rmSync(out, { recursive: true, force: true });
execFileSync('npx', ['drizzle-kit', 'generate', '--config', 'drizzle.config.ts', '--name', 'init'], {
  stdio: 'inherit',
});
const sql = readdirSync(out).find((f) => f.endsWith('.sql'));
if (!sql) throw new Error('drizzle-kit produced no SQL');
mkdirSync('migrations', { recursive: true });
copyFileSync(join(out, sql), 'migrations/0001_init.sql');
rmSync(out, { recursive: true, force: true });
console.log('wrote migrations/0001_init.sql');
