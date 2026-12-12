import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { createOwner } from '../../../src/server/auth/users.js';
import { createBackup } from '../../../src/server/backup/backup.js';
import { runCli } from '../../../src/server/cli.js';
import { openDb } from '../../../src/server/db/client.js';
import { users } from '../../../src/server/db/schema.js';
import { makeTestDb, trackDb } from '../../helpers/db.js';
import { verifyLogin } from '../../../src/server/auth/users.js';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: (dir: string) => ({ env: { DATA_DIR: dir }, out: (l: string) => out.push(l), err: (l: string) => err.push(l) }) };
}

describe('cli', () => {
  it('reset-owner changes the owner hash, prints a working temp password, audits as system', async () => {
    const t = makeTestDb();
    createOwner(t.db, 'o@example.com', 'correct horse battery');
    const before = t.db.select().from(users).get()!.passwordHash;
    const c = capture();
    expect(await runCli(['reset-owner'], c.deps(t.dir))).toBe(0);
    expect(t.db.select().from(users).get()!.passwordHash).not.toBe(before);
    const temp = /Temporary password: (\S+)/.exec(c.out.join('\n'))![1]!;
    expect(await verifyLogin(t.db, 'o@example.com', temp, 'cli')).not.toBeNull();
    expect(c.out.join('\n')).toContain('Settings → Change password');
    const e = queryAudit(t.db, { action: 'user.password_reset', limit: 1 }).items[0]!;
    expect(e.actor).toEqual({ kind: 'system' });
  });

  it('reset-owner fails cleanly with no database or no owner', async () => {
    const t = makeTestDb();
    const c = capture();
    expect(await runCli(['reset-owner'], c.deps(t.dir))).toBe(1);
    expect(c.err.join('\n')).toMatch(/No owner/);
    const c2 = capture();
    expect(await runCli(['reset-owner'], c2.deps(join(t.dir, 'missing')))).toBe(1);
  });

  it('list-backups and restore-backup', async () => {
    const t = makeTestDb();
    createOwner(t.db, 'o@example.com', 'correct horse battery');
    const file = createBackup(t.dbPath, t.backupDir, { appVersion: '1.0.0', schemaVersion: 1 });
    const name = file.split('/').pop()!;
    const c = capture();
    expect(await runCli(['list-backups'], c.deps(t.dir))).toBe(0);
    expect(c.out.join('\n')).toContain(name);

    t.db.$client.exec('DELETE FROM users');
    t.db.$client.close();
    expect(await runCli(['restore-backup', name], capture().deps(t.dir))).toBe(0);
    const db = trackDb(openDb(t.dbPath));
    expect(db.select().from(users).all()).toHaveLength(1);
    expect(queryAudit(db, { action: 'backup.restored', limit: 1 }).items).toHaveLength(1);
  });

  it('restore-backup first keeps a safety copy of the current database and prints its name', async () => {
    const t = makeTestDb();
    createOwner(t.db, 'o@example.com', 'correct horse battery');
    const file = createBackup(t.dbPath, t.backupDir, { appVersion: '1.0.0', schemaVersion: 1 });
    t.db.$client.exec('DELETE FROM users');
    t.db.$client.close();
    const c = capture();
    expect(await runCli(['restore-backup', file.split('/').pop()!], c.deps(t.dir))).toBe(0);
    const line = c.out.find((l) => l.startsWith('Safety backup'))!;
    expect(line).toContain('-pre-restore-');
    const name = /: (\S+)$/.exec(line)![1]!;
    const safety = trackDb(openDb(join(t.backupDir, name)));
    expect(safety.select().from(users).all()).toHaveLength(0); // the state before the restore
    const restored = trackDb(openDb(t.dbPath));
    expect(restored.select().from(users).all()).toHaveLength(1);
  });

  it('reset-owner errors with no owner; restore warns on zero users', async () => {
    const t = makeTestDb();
    const c = capture();
    expect(await runCli(['reset-owner'], c.deps(t.dir))).toBe(1);
    expect(c.err.join('\n')).toMatch(/No owner/);
    const file = createBackup(t.dbPath, t.backupDir, { appVersion: '1.0.0', schemaVersion: 1 });
    t.db.$client.close();
    const c2 = capture();
    expect(await runCli(['restore-backup', file.split('/').pop()!], c2.deps(t.dir))).toBe(0);
    const text = c2.out.join('\n');
    expect(text).toMatch(/WARNING: .*no users.*first-run setup/);
    expect(text).toMatch(/removed or revoked after this backup/);
  });

  it('usage and unknown commands', async () => {
    const c = capture();
    expect(await runCli([], c.deps('/nonexistent'))).toBe(0);
    expect(await runCli(['bogus'], c.deps('/nonexistent'))).toBe(2);
  });
});
