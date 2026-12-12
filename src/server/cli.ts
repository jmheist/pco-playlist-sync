import { existsSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { audit } from './audit/audit.js';
import { resetPassword } from './auth/users.js';
import { createBackup, listBackups, restoreBackup } from './backup/backup.js';
import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { users } from './db/schema.js';
import { versionsOf } from './services.js';
import { eq } from 'drizzle-orm';


export interface CliDeps {
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

const USAGE = `Usage: pps <command>

Commands:
  reset-owner            Set a new temporary password for the owner (prints it)
  list-backups           List database backups
  restore-backup <file>  Replace the database with a backup (stop the app first)`;

/** Plain argv parsing (argv excludes node + script). Returns the process exit code. */
export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => console.error(l));
  const config = loadConfig(deps.env ?? process.env);
  const dbPath = join(config.dataDir, 'app.db');
  const backupDir = join(config.dataDir, 'backups');
  const [cmd, arg] = argv;

  try {
    switch (cmd) {
      case 'reset-owner': {
        if (!existsSync(dbPath)) throw new Error(`No database at ${dbPath}`);
        const db = openDb(dbPath);
        try {
          const owners = db.select().from(users).where(eq(users.role, 'owner')).all();
          if (owners.length === 0) throw new Error('No owner exists yet; complete first-run setup in the web UI');
          if (owners.length !== 1) throw new Error(`Expected exactly one owner but found ${owners.length}; fix the users table first`);
          const owner = owners[0]!;
          const { tempPassword } = resetPassword(db, { kind: 'system' }, owner.id);
          out(`Owner: ${owner.email}`);
          out(`Temporary password: ${tempPassword}`);
          out('All of the owner\'s sessions were signed out. Sign in with it, then change it in Settings → Change password.');
        } finally {
          db.$client.close();
        }
        return 0;
      }
      case 'list-backups': {
        const list = listBackups(backupDir);
        if (!list.length) out('No backups found.');
        for (const b of list) out(`${b.file}\t${b.createdAt.toISOString()}\tapp ${b.appVersion}\tschema ${b.schemaVersion}\t${b.sizeBytes} bytes`);
        return 0;
      }
      case 'restore-backup': {
        if (!arg) throw new Error('restore-backup needs a backup file name');
        const file = isAbsolute(arg) ? arg : join(backupDir, basename(arg));
        // Same safety net as the Settings restore: keep the current database before replacing it.
        if (existsSync(dbPath)) {
          const cur = openDb(dbPath);
          try {
            const v = versionsOf(cur);
            const safety = createBackup(dbPath, backupDir, { schemaVersion: v.schemaVersion, appVersion: `${v.appVersion}-pre-restore` });
            out(`Safety backup of the current database: ${basename(safety)}`);
          } finally {
            cur.$client.close();
          }
        }
        restoreBackup(dbPath, file);
        const db = openDb(dbPath);
        try {
          audit(db, { actor: { kind: 'system' }, action: 'backup.restored', targetType: 'backup', targetId: basename(file) });
          const all = db.select().from(users).all();
          const owners = all.filter((u) => u.role === 'owner').length;
          if (all.length === 0) {
            out('WARNING: the restored database has no users. Anyone who reaches the app will be offered first-run setup and could claim ownership. Complete setup yourself immediately, or restore a different backup.');
          } else if (owners !== 1) {
            out(`WARNING: the restored database has ${owners} owners (expected exactly 1). Fix this before starting the app.`);
          }
        } finally {
          db.$client.close();
        }
        out('NOTE: users, sessions and API keys removed or revoked after this backup was taken are restored too. Review the user list and revoke anything that should stay gone.');
        out(`Restored ${basename(file)}. Start the app again.`);
        return 0;
      }
      default:
        (cmd ? err : out)(USAGE);
        return cmd ? 2 : 0;
    }
  } catch (e) {
    err(`Error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
