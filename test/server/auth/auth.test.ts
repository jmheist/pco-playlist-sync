import { eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import { queryAudit, type Actor } from '../../../src/server/audit/audit.js';
import { createApiKey, revokeApiKey, verifyApiKey } from '../../../src/server/auth/apiKeys.js';
import { AuthError } from '../../../src/server/auth/errors.js';
import { makeGuards } from '../../../src/server/auth/guard.js';
import { acceptInvite, createInvite } from '../../../src/server/auth/invites.js';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  getSession,
  sessionCookie,
} from '../../../src/server/auth/sessions.js';
import {
  createOwner,
  getUser,
  removeUser,
  resetLoginLimiter,
  resetPassword,
  transferOwnership,
  verifyLogin,
} from '../../../src/server/auth/users.js';
import { apiKeys, sessions, users } from '../../../src/server/db/schema.js';
import { makeTestDb } from '../../helpers/db.js';

const PW = 'correct horse battery';
const asUser = (id: string): Actor => ({ kind: 'user', userId: id });
const actions = (db: ReturnType<typeof makeTestDb>['db']) => queryAudit(db, { limit: 100 }).items.map((e) => e.action);
const DAY = 86_400_000;

function setup() {
  const { db } = makeTestDb();
  const owner = createOwner(db, 'Owner@Example.com ', PW);
  const invite = createInvite(db, asUser(owner.id), 'https://x.test');
  const admin = acceptInvite(db, invite.token, 'admin@example.com', PW);
  return { db, owner, admin };
}

beforeEach(() => resetLoginLimiter());

describe('users', () => {
  it('createOwner normalises email, hashes with argon2id, and only works once', () => {
    const { db } = makeTestDb();
    const o = createOwner(db, '  Me@Example.COM ', PW);
    expect(o.email).toBe('me@example.com');
    expect(o.role).toBe('owner');
    expect(db.select().from(users).get()!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(() => createOwner(db, 'b@example.com', PW)).toThrow(AuthError);
    expect(actions(db)).toContain('user.owner_created');
  });

  it('rejects short passwords', () => {
    const { db } = makeTestDb();
    expect(() => createOwner(db, 'a@example.com', 'short')).toThrow(/at least 10/);
  });

  it('an admin cannot remove an admin; the owner can; nobody removes the owner', () => {
    const { db, owner, admin } = setup();
    const inv = createInvite(db, asUser(owner.id), 'https://x.test');
    const admin2 = acceptInvite(db, inv.token, 'a2@example.com', PW);
    expect(() => removeUser(db, asUser(admin.id), admin2.id)).toThrow(AuthError);
    expect(() => removeUser(db, asUser(admin.id), owner.id)).toThrow(AuthError);
    expect(() => removeUser(db, asUser(owner.id), owner.id)).toThrow(/owner cannot be removed/);
    createSession(db, admin2.id);
    removeUser(db, asUser(owner.id), admin2.id);
    expect(getUser(db, admin2.id)).toBeNull();
    expect(db.select().from(sessions).where(eq(sessions.userId, admin2.id)).all()).toHaveLength(0);
    expect(actions(db)).toContain('user.removed');
  });

  it('transfers ownership in one step; old owner becomes admin; owner only', () => {
    const { db, owner, admin } = setup();
    expect(() => transferOwnership(db, asUser(admin.id), admin.id)).toThrow(AuthError);
    transferOwnership(db, asUser(owner.id), admin.id);
    expect(getUser(db, admin.id)!.role).toBe('owner');
    expect(getUser(db, owner.id)!.role).toBe('admin');
    expect(db.select().from(users).all().filter((u) => u.role === 'owner')).toHaveLength(1);
    expect(actions(db)).toContain('owner.transferred');
  });

  it('resetPassword is owner-only, changes the hash, kills sessions, returns a temp password', async () => {
    const { db, owner, admin } = setup();
    createSession(db, admin.id);
    expect(() => resetPassword(db, asUser(admin.id), owner.id)).toThrow(AuthError);
    const { tempPassword } = resetPassword(db, asUser(owner.id), admin.id);
    expect(db.select().from(sessions).all()).toHaveLength(0);
    expect(await verifyLogin(db, 'admin@example.com', PW, '1.1.1.1')).toBeNull();
    expect((await verifyLogin(db, 'admin@example.com', tempPassword, '1.1.1.1'))?.id).toBe(admin.id);
    expect(actions(db)).toContain('user.password_reset');
  });
});

describe('verifyLogin', () => {
  it('succeeds (case-insensitive email), audits login; null + audit on failure', async () => {
    const { db, owner } = setup();
    expect((await verifyLogin(db, ' OWNER@example.com', PW, '1.1.1.1'))?.id).toBe(owner.id);
    expect(await verifyLogin(db, 'owner@example.com', 'nope nope nope', '1.1.1.1')).toBeNull();
    expect(await verifyLogin(db, 'ghost@example.com', PW, '1.1.1.1')).toBeNull();
    const a = actions(db);
    expect(a).toContain('auth.login');
    expect(a.filter((x) => x === 'auth.login_failed')).toHaveLength(2);
  });

  it('rejects the 6th attempt within 15 minutes even with the right password, audited as rate_limited', async () => {
    const { db } = setup();
    const t0 = new Date('2026-01-01T00:00:00Z');
    for (let i = 0; i < 5; i++) {
      expect(await verifyLogin(db, 'owner@example.com', 'wrong wrong wrong', '9.9.9.9', new Date(t0.getTime() + i * 1000))).toBeNull();
    }
    expect(await verifyLogin(db, 'owner@example.com', PW, '9.9.9.9', new Date(t0.getTime() + 6000))).toBeNull();
    const reasons = queryAudit(db, { action: 'auth.login_failed', limit: 50 }).items.map((e) => (e.after as { reason: string }).reason);
    expect(reasons.filter((r) => r === 'rate_limited')).toHaveLength(1);
    expect(reasons.filter((r) => r === 'bad_password')).toHaveLength(5);
    // other IP is unaffected; same IP works after the window passes
    expect(await verifyLogin(db, 'owner@example.com', PW, '8.8.8.8', new Date(t0.getTime() + 7000))).not.toBeNull();
    expect(await verifyLogin(db, 'owner@example.com', PW, '9.9.9.9', new Date(t0.getTime() + 16 * 60_000))).not.toBeNull();
  });
});

describe('hardening', () => {
  it('concurrent wrong attempts cannot dodge the limit', async () => {
    const { db } = setup();
    const res = await Promise.all(
      Array.from({ length: 10 }, () => verifyLogin(db, 'owner@example.com', 'wrong wrong wrong', '7.7.7.7')),
    );
    expect(res.every((r) => r === null)).toBe(true);
    expect(await verifyLogin(db, 'owner@example.com', PW, '7.7.7.7')).toBeNull();
    const reasons = queryAudit(db, { action: 'auth.login_failed', limit: 50 }).items.map((e) => (e.after as { reason: string }).reason);
    expect(reasons.filter((r) => r === 'rate_limited')).toHaveLength(1); // audited once per window
  });

  it('rejects over-long passwords and emails', async () => {
    const { db } = makeTestDb();
    expect(() => createOwner(db, 'a@example.com', 'x'.repeat(1025))).toThrow(AuthError);
    expect(await verifyLogin(db, 'a@example.com', 'x'.repeat(1025), '1.1.1.1')).toBeNull();
    expect(await verifyLogin(db, 'a'.repeat(400) + '@example.com', PW, '1.1.1.1')).toBeNull();
  });

  it('removing a user revokes their API keys', () => {
    const { db, owner, admin } = setup();
    const { key } = createApiKey(db, asUser(admin.id), 'k');
    expect(verifyApiKey(db, key)).not.toBeNull();
    removeUser(db, asUser(owner.id), admin.id);
    expect(verifyApiKey(db, key)).toBeNull();
    expect(actions(db)).toContain('apikey.revoked');
  });

  it('the database allows only one owner', () => {
    const { db, admin } = setup();
    expect(() => db.update(users).set({ role: 'owner' }).where(eq(users.id, admin.id)).run()).toThrow(/UNIQUE/);
  });
});

describe('sessions', () => {
  it('stores only a hash, slides expiry at most hourly, expires and deletes', () => {
    const { db, owner } = setup();
    const t0 = new Date('2026-01-01T00:00:00Z');
    const { token, expiresAt } = createSession(db, owner.id, t0);
    expect(expiresAt.getTime()).toBe(t0.getTime() + 30 * DAY);
    expect(db.select().from(sessions).get()!.id).not.toBe(token);
    const row = () => db.select().from(sessions).get()!;
    getSession(db, token, new Date(t0.getTime() + 60_000));
    expect(row().expiresAt.getTime()).toBe(expiresAt.getTime()); // < 1h: no write
    const later = new Date(t0.getTime() + 2 * 3_600_000);
    expect(getSession(db, token, later)!.user.id).toBe(owner.id);
    expect(row().expiresAt.getTime()).toBe(later.getTime() + 30 * DAY);
    expect(getSession(db, token, new Date(later.getTime() + 31 * DAY))).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(0);
  });

  it('destroySession invalidates; cookie flags', () => {
    const { db, owner } = setup();
    const { token, expiresAt } = createSession(db, owner.id);
    destroySession(db, token);
    expect(getSession(db, token)).toBeNull();
    expect(sessionCookie('t', expiresAt, false)).toMatch(/HttpOnly; SameSite=Lax/);
    expect(sessionCookie('t', expiresAt, false)).not.toMatch(/Secure/);
    expect(sessionCookie('t', expiresAt, true)).toMatch(/; Secure/);
    expect(clearSessionCookie(true)).toMatch(/Max-Age=0; Secure/);
  });
});

describe('invites', () => {
  it('works once, builds the url, creates an admin, expires at 7 days', () => {
    const { db, owner } = setup();
    const t0 = new Date('2026-01-01T00:00:00Z');
    const inv = createInvite(db, asUser(owner.id), 'https://pps.test/', t0);
    expect(inv.url).toBe(`https://pps.test/invite/${inv.token}`);
    expect(inv.expiresAt.getTime()).toBe(t0.getTime() + 7 * DAY);
    const u = acceptInvite(db, inv.token, 'New@Example.com', PW, t0);
    expect(u.role).toBe('admin');
    expect(() => acceptInvite(db, inv.token, 'other@example.com', PW, t0)).toThrow(/invalid or has expired/);
    const inv2 = createInvite(db, asUser(owner.id), 'https://pps.test', t0);
    expect(() => acceptInvite(db, inv2.token, 'late@example.com', PW, new Date(t0.getTime() + 7 * DAY))).toThrow(AuthError);
    expect(() => acceptInvite(db, inv2.token, 'new@example.com', PW, t0)).toThrow(/in use/);
    expect(actions(db)).toEqual(expect.arrayContaining(['user.invite_created', 'user.invite_accepted']));
  });
});

describe('api keys', () => {
  it('shows the key once (pps_ prefix, hashed at rest); authenticates; fails after revoke', () => {
    const { db, owner } = setup();
    const { id, key } = createApiKey(db, asUser(owner.id), 'companion');
    expect(key).toMatch(/^pps_[A-Za-z0-9_-]{43}$/);
    expect(db.select().from(apiKeys).get()!.keyHash).not.toContain(key);
    expect(verifyApiKey(db, key)?.id).toBe(id);
    expect(verifyApiKey(db, key + 'x')).toBeNull();
    revokeApiKey(db, asUser(owner.id), id);
    expect(verifyApiKey(db, key)).toBeNull();
    expect(actions(db)).toEqual(expect.arrayContaining(['apikey.created', 'apikey.revoked']));
  });
});

describe('guards', () => {
  it('requireUser / requireOwner / requireUserOrApiKey set req.actor', async () => {
    const { db, owner, admin } = setup();
    const g = makeGuards(db);
    const app = Fastify();
    app.get('/u', { preHandler: g.requireUser }, async (req) => req.actor);
    app.get('/o', { preHandler: g.requireOwner }, async (req) => req.actor);
    app.get('/k', { preHandler: g.requireUserOrApiKey }, async (req) => req.actor);
    const ownerCookie = `sid=${createSession(db, owner.id).token}`;
    const adminCookie = `sid=${createSession(db, admin.id).token}`;
    const { id, key } = createApiKey(db, asUser(owner.id), 'k');

    expect((await app.inject('/u')).statusCode).toBe(401);
    const u = await app.inject({ url: '/u', headers: { cookie: adminCookie } });
    expect(u.json()).toEqual({ kind: 'user', userId: admin.id });
    expect((await app.inject({ url: '/o', headers: { cookie: adminCookie } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/o', headers: { cookie: ownerCookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/u', headers: { 'x-api-key': key } })).statusCode).toBe(401);
    const k = await app.inject({ url: '/k', headers: { 'x-api-key': key } });
    expect(k.json()).toEqual({ kind: 'api_key', keyId: id });
    expect((await app.inject({ url: '/k', headers: { 'x-api-key': 'pps_bad' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/k', headers: { cookie: ownerCookie } })).statusCode).toBe(200);
    revokeApiKey(db, asUser(owner.id), id);
    expect((await app.inject({ url: '/k', headers: { 'x-api-key': key } })).statusCode).toBe(401);
  });
});
