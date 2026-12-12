import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, compatFloorAt } from '../../src/server/db/migrate.js';

const run = (arg: string) => spawnSync('npx', ['tsx', 'scripts/check-compat.ts', arg], { encoding: 'utf8' });

describe('scripts/check-compat.ts', () => {
  it('passes when the previous release schema is at or above the compat floor', () => {
    const r = run(String(Math.max(SCHEMA_VERSION, compatFloorAt(SCHEMA_VERSION))));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ok:');
  });

  it('fails when the compat floor is above the previous release schema', () => {
    const floor = compatFloorAt(SCHEMA_VERSION);
    const r = run(String(floor - 1));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('rollback would break');
  });

  it('rejects a missing or invalid argument', () => {
    expect(run('abc').status).toBe(2);
  });
});
