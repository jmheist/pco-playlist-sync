import { and, eq, isNull } from 'drizzle-orm';
import { audit, type Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { invites } from '../db/schema.js';
import { AuthError } from './errors.js';
import { hashToken, newToken } from './tokens.js';
import { assertPassword, insertUser, normalizeEmail, type User } from './users.js';

export const INVITE_TTL_MS = 7 * 86_400_000;

export function createInvite(
  db: Db,
  actor: Actor,
  baseUrl: string,
  now: Date = new Date(),
): { token: string; url: string; expiresAt: Date } {
  if (actor.kind !== 'user') throw new AuthError('forbidden', 'Only a signed-in user can invite');
  const token = newToken();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const id = crypto.randomUUID();
  db.insert(invites).values({ id, tokenHash: hashToken(token), createdBy: actor.userId, createdAt: now, expiresAt }).run();
  audit(db, { actor, action: 'user.invite_created', targetType: 'invite', targetId: id, after: { expiresAt: expiresAt.toISOString() } });
  return { token, url: `${baseUrl.replace(/\/+$/, '')}/invite/${token}`, expiresAt };
}

/** Single-use. Creates an admin. Throws invalid_invite for unknown, used or expired tokens. */
export function acceptInvite(db: Db, token: string, email: string, password: string, now: Date = new Date()): User {
  const e = normalizeEmail(email);
  assertPassword(password);
  return db.transaction(() => {
    const inv = db.select().from(invites).where(eq(invites.tokenHash, hashToken(token))).get();
    if (!inv || inv.usedAt || inv.expiresAt.getTime() <= now.getTime()) {
      throw new AuthError('invalid_invite', 'This invite is invalid or has expired');
    }
    const user = insertUser(db, e, password, 'admin');
    const claimed = db
      .update(invites)
      .set({ usedBy: user.id, usedAt: now })
      .where(and(eq(invites.id, inv.id), isNull(invites.usedAt)))
      .run();
    if (claimed.changes !== 1) throw new AuthError('invalid_invite', 'This invite is invalid or has expired');
    audit(db, {
      actor: { kind: 'user', userId: user.id },
      action: 'user.invite_accepted',
      targetType: 'invite',
      targetId: inv.id,
      after: { email: e },
    });
    return user;
  });
}

/** True if the token names an unused, unexpired invite. Does not consume it. */
export function isInviteValid(db: Db, token: string, now: Date = new Date()): boolean {
  const inv = db.select().from(invites).where(eq(invites.tokenHash, hashToken(token))).get();
  return !!inv && !inv.usedAt && inv.expiresAt.getTime() > now.getTime();
}
