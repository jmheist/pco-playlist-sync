import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { secrets } from '../db/schema.js';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretKey =
  | 'pco.appId'
  | 'pco.secret'
  | 'spotify.clientId'
  | 'spotify.clientSecret'
  | 'spotify.refreshToken'
  | 'spotify.accessToken'
  | 'spotify.accessTokenExpiresAt';

export interface SecretStore {
  /** The value, or null when absent or when it cannot be decrypted with the current key (see `has`). */
  get(key: SecretKey): string | null;
  /** Whether a value is stored, decryptable or not. `has && get === null` means it needs re-entering. */
  has(key: SecretKey): boolean;
  set(key: SecretKey, value: string): void;
  delete(key: SecretKey): void;
}

/** Reads `<dataDir>/secret.key`, creating 32 random bytes (mode 0600) if absent. Never overwrites. */
export function loadOrCreateKey(dataDir: string): Buffer {
  const path = join(dataDir, 'secret.key');
  if (!existsSync(path)) {
    mkdirSync(dataDir, { recursive: true });
    try {
      const fd = openSync(path, 'wx', 0o600); // 'wx' fails if a concurrent writer created it first
      try {
        writeSync(fd, randomBytes(KEY_BYTES));
      } finally {
        closeSync(fd);
      }
      chmodSync(path, 0o600); // not subject to umask
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  const key = readFileSync(path);
  if (key.length !== KEY_BYTES) {
    throw new Error(`secret.key must be exactly ${KEY_BYTES} bytes (found ${key.length}); refusing to use or overwrite it`);
  }
  return key;
}

export interface SecretStoreOptions {
  /** Where undecryptable-secret warnings go (names only, never values). Default: console.warn. */
  warn?: (msg: string) => void;
}

/**
 * AES-256-GCM. Stored as base64(iv | tag | ciphertext); the secret's name is bound as AAD.
 * A value that fails to decrypt (wrong secret.key, e.g. a database restored without its key, or tampering) reads as
 * absent, so the app keeps working and asks for the connection again; each name is warned about once.
 */
export function createSecretStore(db: Db, key: Buffer, opts: SecretStoreOptions = {}): SecretStore {
  if (key.length !== KEY_BYTES) throw new Error(`encryption key must be ${KEY_BYTES} bytes`);
  const warn = opts.warn ?? ((msg: string) => console.warn(msg));
  const warned = new Set<string>();

  function encrypt(name: string, value: string): string {
    const iv = randomBytes(IV_BYTES);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(name, 'utf8'));
    const ct = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }

  function decrypt(name: string, stored: string): string {
    const raw = Buffer.from(stored, 'base64');
    if (raw.length < IV_BYTES + TAG_BYTES) throw new Error(`secret ${name} is corrupt`);
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES));
    d.setAAD(Buffer.from(name, 'utf8'));
    d.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([d.update(raw.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString('utf8');
  }

  return {
    get(name) {
      const row = db.select().from(secrets).where(eq(secrets.key, name)).get();
      if (!row) return null;
      try {
        return decrypt(name, row.ciphertext);
      } catch {
        if (!warned.has(name)) {
          warned.add(name);
          warn(`stored ${name} cannot be decrypted with the current secret.key; reconnect or restore the original key`);
        }
        return null;
      }
    },
    has(name) {
      return db.select({ key: secrets.key }).from(secrets).where(eq(secrets.key, name)).get() !== undefined;
    },
    set(name, value) {
      const ciphertext = encrypt(name, value);
      warned.delete(name);
      db.insert(secrets)
        .values({ key: name, ciphertext })
        .onConflictDoUpdate({ target: secrets.key, set: { ciphertext } })
        .run();
    },
    delete(name) {
      db.delete(secrets).where(eq(secrets.key, name)).run();
    },
  };
}
