import { hashSync, verify } from '@node-rs/argon2';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { audit, type Actor } from '../audit/audit.js';
import type { Db } from '../db/client.js';
import { apiKeys, sessions, users } from '../db/schema.js';
import { AuthError } from './errors.js';
import { hashToken } from './tokens.js';

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 1024;
const MAX_EMAIL_KEY = 320;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60_000;

export interface User {
  id: string;
  email: string;
  role: 'owner' | 'admin';
  createdAt: Date;
  lastLoginAt: Date | null;
}

type UserRow = typeof users.$inferSelect;

export function toUser(r: UserRow): User {
  return { id: r.id, email: r.email, role: r.role, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt };
}

export function normalizeEmail(email: string): string {
  const e = email.trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AuthError('invalid_email', 'Invalid email address');
  return e;
}

export function assertPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError('weak_password', `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new AuthError('weak_password', `Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
}

export function hashPassword(password: string): string {
  return hashSync(password); // @node-rs/argon2 default algorithm is argon2id
}

export function getUser(db: Db, id: string): User | null {
  const r = db.select().from(users).where(eq(users.id, id)).get();
  return r ? toUser(r) : null;
}

export function listUsers(db: Db): User[] {
  return db.select().from(users).all().map(toUser);
}

/** Inserts a user. Throws email_taken on a duplicate (callers normalise + validate first). */
export function insertUser(db: Db, email: string, password: string, role: 'owner' | 'admin'): User {
  if (db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()) {
    throw new AuthError('email_taken', 'Email already in use');
  }
  const row = { id: crypto.randomUUID(), email, passwordHash: hashPassword(password), role };
  db.insert(users).values(row).run();
  return toUser(db.select().from(users).where(eq(users.id, row.id)).get()!);
}

/** First-run setup only: throws if any user exists. */
export function createOwner(db: Db, email: string, password: string): User {
  const e = normalizeEmail(email);
  assertPassword(password);
  return db.transaction(() => {
    if (db.select({ n: sql<number>`count(*)` }).from(users).get()!.n > 0) {
      throw new AuthError('owner_exists', 'An owner already exists');
    }
    const user = insertUser(db, e, password, 'owner');
    audit(db, { actor: { kind: 'system' }, action: 'user.owner_created', targetType: 'user', targetId: user.id, after: { email: e } });
    return user;
  });
}

// --- login + rate limit -------------------------------------------------------------------
// Failures are tracked in an in-memory map keyed (email, ip): simple, no extra table. It resets on
// restart, which is acceptable for a self-hosted single-process app (a restart needs host access).
// Each attempt reserves its slot synchronously before any await, so concurrent attempts cannot
// lose updates; a successful login releases its own reservation.
interface Bucket {
  times: number[];
  limitAudited: boolean;
}
const failures = new Map<string, Bucket>();
let lastSweep = 0;

export function resetLoginLimiter(): void {
  failures.clear();
  lastSweep = 0;
}

function sweep(now: number): void {
  if (now - lastSweep < LOGIN_WINDOW_MS) return;
  lastSweep = now;
  for (const [k, b] of failures) {
    b.times = b.times.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (!b.times.length) failures.delete(k);
  }
}

function bucketFor(key: string, now: number): Bucket {
  let b = failures.get(key);
  if (!b) {
    b = { times: [], limitAudited: false };
    failures.set(key, b);
  }
  b.times = b.times.filter((t) => now - t < LOGIN_WINDOW_MS);
  if (b.times.length < LOGIN_MAX_FAILURES) b.limitAudited = false;
  return b;
}

// Verified against when the email is unknown so timing doesn't reveal which emails exist.
let dummyHash: string | null = null;

/** Returns the user on success, null on any failure (unknown email, wrong password, rate limited). */
export async function verifyLogin(
  db: Db,
  email: string,
  password: string,
  ip: string,
  now: Date = new Date(),
): Promise<User | null> {
  const e = email.trim().toLowerCase();
  const t = now.getTime();
  const fail = (reason: string): null => {
    audit(db, { actor: { kind: 'system' }, action: 'auth.login_failed', targetType: 'user', after: { email: e.slice(0, MAX_EMAIL_KEY), ip, reason } });
    return null;
  };
  if (password.length > MAX_PASSWORD_LENGTH || e.length > MAX_EMAIL_KEY) return fail('invalid_input');
  sweep(t);
  const key = `${e}\u0000${ip}`;
  const bucket = bucketFor(key, t);
  if (bucket.times.length >= LOGIN_MAX_FAILURES) {
    if (bucket.limitAudited) return null; // audit only the first blocked attempt per window
    bucket.limitAudited = true;
    return fail('rate_limited');
  }
  bucket.times.push(t); // reserve before awaiting

  const row = db.select().from(users).where(eq(users.email, e)).get();
  let ok = false;
  if (row) {
    ok = await verify(row.passwordHash, password).catch(() => false);
  } else {
    dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
    await verify(dummyHash, password).catch(() => false);
  }
  if (!row || !ok) return fail(row ? 'bad_password' : 'unknown_user');

  const i = bucket.times.indexOf(t);
  if (i >= 0) bucket.times.splice(i, 1);
  if (!bucket.times.length) failures.delete(key);
  db.update(users).set({ lastLoginAt: now }).where(eq(users.id, row.id)).run();
  const user = toUser({ ...row, lastLoginAt: now });
  audit(db, { actor: { kind: 'user', userId: row.id }, action: 'auth.login', targetType: 'user', targetId: row.id, after: { ip } });
  return user;
}

/**
 * The signed-in user changes their own password. The current password is checked with the login limiter (same
 * (email, ip) bucket, so this cannot be used to brute-force around it). On success the hash is replaced, every other
 * session of the user is ended (the one in `keepSessionToken` stays) and `user.password_changed` is audited.
 */
export async function changePassword(
  db: Db,
  userId: string,
  currentPassword: string,
  newPassword: string,
  opts: { keepSessionToken: string | null; ip: string; now?: Date },
): Promise<void> {
  const row = db.select().from(users).where(eq(users.id, userId)).get();
  if (!row) throw new AuthError('not_found', 'User not found');
  const t = (opts.now ?? new Date()).getTime();
  sweep(t);
  const key = `${row.email}\u0000${opts.ip}`;
  const bucket = bucketFor(key, t);
  if (bucket.times.length >= LOGIN_MAX_FAILURES) {
    throw new AuthError('rate_limited', 'Too many wrong passwords; try again in 15 minutes');
  }
  bucket.times.push(t); // reserve before awaiting
  const ok = currentPassword.length <= MAX_PASSWORD_LENGTH && (await verify(row.passwordHash, currentPassword).catch(() => false));
  if (!ok) throw new AuthError('wrong_password', 'The current password is incorrect');
  const i = bucket.times.indexOf(t);
  if (i >= 0) bucket.times.splice(i, 1);
  if (!bucket.times.length) failures.delete(key);
  assertPassword(newPassword);
  const passwordHash = hashPassword(newPassword);
  db.transaction(() => {
    db.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
    const others = opts.keepSessionToken
      ? and(eq(sessions.userId, userId), ne(sessions.id, hashToken(opts.keepSessionToken)))
      : eq(sessions.userId, userId);
    db.delete(sessions).where(others).run();
    audit(db, { actor: { kind: 'user', userId }, action: 'user.password_changed', targetType: 'user', targetId: userId });
  });
}

// --- owner-only operations ----------------------------------------------------------------
function requireOwnerActor(db: Db, actor: Actor): void {
  if (actor.kind !== 'user' || getUser(db, actor.userId)?.role !== 'owner') {
    throw new AuthError('forbidden', 'Only the owner can do this');
  }
}

export function removeUser(db: Db, actor: Actor, userId: string): void {
  requireOwnerActor(db, actor);
  const target = getUser(db, userId);
  if (!target) throw new AuthError('not_found', 'User not found');
  if (target.role === 'owner') throw new AuthError('forbidden', 'The owner cannot be removed');
  db.transaction(() => {
    const keys = db.select().from(apiKeys).where(and(eq(apiKeys.createdBy, userId), isNull(apiKeys.revokedAt))).all();
    for (const k of keys) {
      db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, k.id)).run();
      audit(db, { actor, action: 'apikey.revoked', targetType: 'api_key', targetId: k.id, before: { name: k.name }, after: { reason: 'creator_removed' } });
    }
    db.delete(sessions).where(eq(sessions.userId, userId)).run();
    db.delete(users).where(eq(users.id, userId)).run();
    audit(db, { actor, action: 'user.removed', targetType: 'user', targetId: userId, before: { email: target.email, role: target.role } });
  });
}

export function transferOwnership(db: Db, actor: Actor, toUserId: string): void {
  requireOwnerActor(db, actor);
  const ownerId = (actor as { userId: string }).userId;
  const target = getUser(db, toUserId);
  if (!target) throw new AuthError('not_found', 'User not found');
  if (target.id === ownerId) throw new AuthError('forbidden', 'You are already the owner');
  db.transaction(() => {
    // Demote first: the unique owner index allows only one owner at a time.
    db.update(users).set({ role: 'admin' }).where(and(eq(users.id, ownerId), eq(users.role, 'owner'))).run();
    db.update(users).set({ role: 'owner' }).where(eq(users.id, toUserId)).run();
    audit(db, { actor, action: 'owner.transferred', targetType: 'user', targetId: toUserId, before: { owner: ownerId }, after: { owner: toUserId } });
  });
}

/** Owner (or the system/CLI actor) only: sets a random temporary password and signs the user out everywhere. */
export function resetPassword(db: Db, actor: Actor, userId: string): { tempPassword: string } {
  if (actor.kind !== 'system') requireOwnerActor(db, actor);
  const target = getUser(db, userId);
  if (!target) throw new AuthError('not_found', 'User not found');
  const tempPassword = randomBytes(12).toString('base64url');
  db.transaction(() => {
    db.update(users).set({ passwordHash: hashPassword(tempPassword) }).where(eq(users.id, userId)).run();
    db.delete(sessions).where(eq(sessions.userId, userId)).run();
    audit(db, { actor, action: 'user.password_reset', targetType: 'user', targetId: userId });
  });
  return { tempPassword };
}
