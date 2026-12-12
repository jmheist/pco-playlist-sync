import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import { hashToken, newToken } from './tokens.js';
import { toUser, type User } from './users.js';

export const SESSION_TTL_MS = 30 * 86_400_000;
const EXTEND_AFTER_MS = 3_600_000; // slide the expiry at most once per hour
export const SESSION_COOKIE = 'sid';

export function createSession(db: Db, userId: string, now: Date = new Date()): { token: string; expiresAt: Date } {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  db.insert(sessions).values({ id: hashToken(token), userId, createdAt: now, expiresAt, lastSeenAt: now }).run();
  return { token, expiresAt };
}

/** The session's user, or null. Expired sessions are deleted. Slides the expiry (at most hourly). */
export function getSession(db: Db, token: string, now: Date = new Date()): { user: User; expiresAt: Date } | null {
  const id = hashToken(token);
  const s = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!s) return null;
  if (s.expiresAt.getTime() <= now.getTime()) {
    db.delete(sessions).where(eq(sessions.id, id)).run();
    return null;
  }
  const u = db.select().from(users).where(eq(users.id, s.userId)).get();
  if (!u) return null;
  let expiresAt = s.expiresAt;
  if (now.getTime() - (s.lastSeenAt ?? s.createdAt).getTime() >= EXTEND_AFTER_MS) {
    expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    db.update(sessions).set({ expiresAt, lastSeenAt: now }).where(eq(sessions.id, id)).run();
  }
  return { user: toUser(u), expiresAt };
}

export function destroySession(db: Db, token: string): void {
  db.delete(sessions).where(eq(sessions.id, hashToken(token))).run();
}

export function sessionCookie(token: string, expiresAt: Date, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${expiresAt.toUTCString()}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function readSessionToken(cookieHeader: string | undefined): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) return part.slice(i + 1).trim() || null;
  }
  return null;
}
