import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { secrets } from '../../src/server/db/schema.js';
import { createSecretStore, loadOrCreateKey } from '../../src/server/secrets/crypto.js';
import { makeTempDir, makeTestDb } from '../helpers/db.js';

describe('loadOrCreateKey', () => {
  it('creates a 32-byte key file with mode 0600 and reuses it', () => {
    const { dir } = makeTempDir();
    const k1 = loadOrCreateKey(dir);
    expect(k1).toHaveLength(32);
    const path = join(dir, 'secret.key');
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(loadOrCreateKey(dir).equals(k1)).toBe(true);
    expect(readFileSync(path).equals(k1)).toBe(true);
  });

  it('rejects a key file of the wrong length without overwriting it', () => {
    const { dir } = makeTempDir();
    const path = join(dir, 'secret.key');
    writeFileSync(path, 'short');
    expect(() => loadOrCreateKey(dir)).toThrow(/32 bytes/);
    expect(readFileSync(path, 'utf8')).toBe('short');
  });
});

describe('SecretStore', () => {
  const key = randomBytes(32);

  it('round-trips a value and returns null when absent', () => {
    const { db } = makeTestDb();
    const s = createSecretStore(db, key);
    expect(s.get('pco.secret')).toBeNull();
    s.set('pco.secret', 'hunter2-é');
    expect(s.get('pco.secret')).toBe('hunter2-é');
    s.set('pco.secret', 'second');
    expect(s.get('pco.secret')).toBe('second');
  });

  it('does not store the plaintext', () => {
    const { db } = makeTestDb();
    createSecretStore(db, key).set('spotify.clientSecret', 'plaintext-needle');
    const rows = db.select().from(secrets).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ciphertext).not.toContain('plaintext-needle');
    expect(Buffer.from(rows[0]!.ciphertext, 'base64').toString('latin1')).not.toContain('plaintext-needle');
  });

  it('uses a fresh IV per write', () => {
    const { db } = makeTestDb();
    const s = createSecretStore(db, key);
    s.set('pco.appId', 'same');
    const a = db.select().from(secrets).all()[0]!.ciphertext;
    s.set('pco.appId', 'same');
    const b = db.select().from(secrets).all()[0]!.ciphertext;
    expect(a).not.toBe(b);
  });

  it('with the wrong key: get() is null, has() is true, and it warns once per name without the value', () => {
    const { db } = makeTestDb();
    createSecretStore(db, key).set('pco.secret', 'value-needle');
    const warn = vi.fn();
    const s = createSecretStore(db, randomBytes(32), { warn });
    expect(s.get('pco.secret')).toBeNull();
    expect(s.get('pco.secret')).toBeNull();
    expect(s.has('pco.secret')).toBe(true);
    expect(s.has('pco.appId')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'stored pco.secret cannot be decrypted with the current secret.key; reconnect or restore the original key',
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('value-needle');
  });

  it('has() reflects set and delete', () => {
    const { db } = makeTestDb();
    const s = createSecretStore(db, key);
    expect(s.has('spotify.refreshToken')).toBe(false);
    s.set('spotify.refreshToken', 'r');
    expect(s.has('spotify.refreshToken')).toBe(true);
    s.delete('spotify.refreshToken');
    expect(s.has('spotify.refreshToken')).toBe(false);
  });

  it('does not decrypt a ciphertext swapped to another secret name', () => {
    const { db } = makeTestDb();
    const warn = vi.fn();
    const s = createSecretStore(db, key, { warn });
    s.set('pco.appId', 'app-id');
    s.set('pco.secret', 'the-secret');
    const rows = db.select().from(secrets).all();
    const appId = rows.find((r) => r.key === 'pco.appId')!.ciphertext;
    db.$client.prepare('UPDATE secrets SET ciphertext = ? WHERE key = ?').run(appId, 'pco.secret');
    expect(s.get('pco.secret')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not decrypt tampered ciphertext', () => {
    const { db } = makeTestDb();
    const warn = vi.fn();
    const s = createSecretStore(db, key, { warn });
    s.set('pco.secret', 'v');
    const raw = Buffer.from(db.select().from(secrets).all()[0]!.ciphertext, 'base64');
    raw[raw.length - 1]! ^= 1;
    db.$client.prepare('UPDATE secrets SET ciphertext = ?').run(raw.toString('base64'));
    expect(s.get('pco.secret')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('deletes a secret', () => {
    const { db } = makeTestDb();
    const s = createSecretStore(db, key);
    s.set('spotify.refreshToken', 'r');
    s.delete('spotify.refreshToken');
    expect(s.get('spotify.refreshToken')).toBeNull();
    s.delete('spotify.refreshToken');
  });

  it('rejects a key that is not 32 bytes', () => {
    const { db } = makeTestDb();
    expect(() => createSecretStore(db, randomBytes(16))).toThrow(/32 bytes/);
  });
});
