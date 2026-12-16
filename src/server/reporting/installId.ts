import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The anonymous install ID: `<dataDir>/install-id`, a random UUID v4 (mode 0600). Created once and never
 * overwritten; it lives outside the database so a backup or restore never copies one install's ID to another.
 * A file with anything else in it is replaced.
 */
export function loadOrCreateInstallId(dataDir: string): string {
  const path = join(dataDir, 'install-id');
  if (!existsSync(path)) {
    mkdirSync(dataDir, { recursive: true });
    try {
      const fd = openSync(path, 'wx', 0o600); // fails if a concurrent writer created it first
      try {
        writeSync(fd, `${randomUUID()}\n`);
      } finally {
        closeSync(fd);
      }
      chmodSync(path, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  const existing = readFileSync(path, 'utf8').trim();
  if (UUID_V4.test(existing)) return existing;
  const fresh = randomUUID();
  writeFileSync(path, `${fresh}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return fresh;
}
