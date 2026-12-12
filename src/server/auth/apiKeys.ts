import { eq } from 'drizzle-orm';
import { audit, type Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { apiKeys } from '../db/schema.js';
import { AuthError } from './errors.js';
import { hashToken, newToken } from './tokens.js';

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

type Row = typeof apiKeys.$inferSelect;
const toKey = (r: Row): ApiKey => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
  revokedAt: r.revokedAt,
});

/** The plaintext key is returned once; only its SHA-256 hash is stored. Format `pps_<token>`. */
export function createApiKey(db: Db, actor: Actor, name: string): { id: string; key: string } {
  if (actor.kind !== 'user') throw new AuthError('forbidden', 'Only a signed-in user can create API keys');
  const key = `pps_${newToken()}`;
  const id = crypto.randomUUID();
  db.insert(apiKeys)
    .values({ id, name: name.trim(), keyHash: hashToken(key), prefix: key.slice(0, 8), createdBy: actor.userId })
    .run();
  audit(db, { actor, action: 'apikey.created', targetType: 'api_key', targetId: id, after: { name: name.trim() } });
  return { id, key };
}

/** Returns the key record if valid and not revoked, and stamps last-used. */
export function verifyApiKey(db: Db, key: string, now: Date = new Date()): ApiKey | null {
  if (!key.startsWith('pps_')) return null;
  const r = db.select().from(apiKeys).where(eq(apiKeys.keyHash, hashToken(key))).get();
  if (!r || r.revokedAt) return null;
  db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, r.id)).run();
  return toKey({ ...r, lastUsedAt: now });
}

export function listApiKeys(db: Db): ApiKey[] {
  return db.select().from(apiKeys).all().map(toKey);
}

export function revokeApiKey(db: Db, actor: Actor, id: string, now: Date = new Date()): void {
  if (actor.kind !== 'user') throw new AuthError('forbidden', 'Only a signed-in user can revoke API keys');
  const r = db.select().from(apiKeys).where(eq(apiKeys.id, id)).get();
  if (!r) throw new AuthError('not_found', 'API key not found');
  if (r.revokedAt) return;
  db.update(apiKeys).set({ revokedAt: now }).where(eq(apiKeys.id, id)).run();
  audit(db, { actor, action: 'apikey.revoked', targetType: 'api_key', targetId: id, before: { name: r.name } });
}
