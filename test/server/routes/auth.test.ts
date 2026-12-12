import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { createInvite } from '../../../src/server/auth/invites.js';
import { users } from '../../../src/server/db/schema.js';
import { buildRouteTestApp, OWNER, sessionCookieOf, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

describe('auth routes', () => {
  it('logs in, reports me, logs out (destroying the session and auditing)', async () => {
    const { app, db } = await buildRouteTestApp();
    await setupOwner(app);

    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });
    expect(login.statusCode).toBe(200);
    const cookie = sessionCookieOf(login);
    const owner = db.select().from(users).where(eq(users.email, OWNER.email)).get()!;
    expect(login.json()).toEqual({ id: owner.id, email: OWNER.email, role: 'owner' });

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ id: owner.id, email: OWNER.email, role: 'owner' });

    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers['set-cookie'])).toMatch(/^sid=; .*Max-Age=0/);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);

    const logouts = queryAudit(db, { action: 'auth.logout', limit: 5 }).items;
    expect(logouts).toHaveLength(1);
    expect(logouts[0]!.actor).toEqual({ kind: 'user', userId: owner.id });
  });

  it('answers a wrong password or unknown email with the same generic 401', async () => {
    const { app } = await buildRouteTestApp();
    await setupOwner(app);
    const wrong = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { ...OWNER, password: 'wrong password!' } });
    const unknown = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@example.org', password: 'whatever123' } });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.headers['set-cookie']).toBeUndefined();
  });

  it('400s a malformed login body', async () => {
    const { app } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@b.co' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_request');
  });

  it('GET /auth/me without a session is 401 in the {code, error} shape', async () => {
    const { app } = await buildRouteTestApp();
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'unauthorized', error: expect.any(String) });
  });

  it('logout without a session, or with a stale cookie, is still 204 and clears the cookie (no audit)', async () => {
    const { app, db } = await buildRouteTestApp();
    for (const headers of [{}, { cookie: 'sid=stale-token' }]) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers });
      expect(res.statusCode).toBe(204);
      expect(String(res.headers['set-cookie'])).toMatch(/^sid=; .*Max-Age=0/);
    }
    expect(queryAudit(db, { action: 'auth.logout', limit: 5 }).items).toEqual([]);
  });

  it('checks and accepts an invite: creates an admin and signs them in; the invite is single use', async () => {
    const { app, db } = await buildRouteTestApp();
    await setupOwner(app);
    const owner = db.select().from(users).get()!;
    const { token } = createInvite(db, { kind: 'user', userId: owner.id }, 'http://localhost:8888');

    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).json()).toEqual({ valid: true });
    expect((await app.inject({ method: 'GET', url: '/api/invites/bogus' })).json()).toEqual({ valid: false });

    const accept = await app.inject({
      method: 'POST',
      url: `/api/invites/${token}/accept`,
      payload: { email: 'Admin@Example.org', password: 'admin password 1' },
    });
    expect(accept.statusCode).toBe(201);
    expect(accept.json()).toMatchObject({ email: 'admin@example.org', role: 'admin' });
    const cookie = sessionCookieOf(accept);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().role).toBe('admin');

    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).json()).toEqual({ valid: false });
    const again = await app.inject({
      method: 'POST',
      url: `/api/invites/${token}/accept`,
      payload: { email: 'other@example.org', password: 'admin password 2' },
    });
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe('invalid_invite');
    expect(queryAudit(db, { action: 'user.invite_accepted', limit: 5 }).items).toHaveLength(1);
  });

  it('rejects an invite accept with a weak password (400) without consuming the invite', async () => {
    const { app, db } = await buildRouteTestApp();
    await setupOwner(app);
    const owner = db.select().from(users).get()!;
    const { token } = createInvite(db, { kind: 'user', userId: owner.id }, 'http://localhost:8888');
    const res = await app.inject({ method: 'POST', url: `/api/invites/${token}/accept`, payload: { email: 'a@b.co', password: 'short' } });
    expect(res.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).json()).toEqual({ valid: true });
  });
});

describe('POST /api/auth/password', () => {
  const NEW = 'a brand new passphrase';
  const change = (app: Awaited<ReturnType<typeof buildRouteTestApp>>['app'], cookie: string | undefined, payload: object) =>
    app.inject({ method: 'POST', url: '/api/auth/password', headers: cookie ? { cookie } : {}, payload });

  it('changes the password, keeps this session, ends the others and audits (no secrets in the audit)', async () => {
    const { app, db } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const other = sessionCookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER }));

    const res = await change(app, cookie, { currentPassword: OWNER.password, newPassword: NEW });
    expect(res.statusCode).toBe(204);

    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: other } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER.email, password: NEW } })).statusCode).toBe(200);

    const entries = queryAudit(db, { action: 'user.password_changed', limit: 5 }).items;
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(NEW);
    expect(JSON.stringify(entries)).not.toContain(OWNER.password);
  });

  it('rejects a wrong current password (403 wrong_password) and leaves everything unchanged', async () => {
    const { app, db } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await change(app, cookie, { currentPassword: 'not the password', newPassword: NEW });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'wrong_password', error: expect.any(String) });
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER })).statusCode).toBe(200);
    expect(queryAudit(db, { action: 'user.password_changed', limit: 5 }).items).toEqual([]);
  });

  it('rejects a weak new password (400 weak_password)', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await change(app, cookie, { currentPassword: OWNER.password, newPassword: 'short' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'weak_password' });
  });

  it('is rate limited like login: after 5 wrong attempts even the right password is refused (429)', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    for (let i = 0; i < 5; i++) expect((await change(app, cookie, { currentPassword: `wrong-${i}`, newPassword: NEW })).statusCode).toBe(403);
    const res = await change(app, cookie, { currentPassword: OWNER.password, newPassword: NEW });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'rate_limited' });
  });

  it('needs a signed-in session, a JSON body and a same-site Origin', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    expect((await change(app, undefined, { currentPassword: OWNER.password, newPassword: NEW })).statusCode).toBe(401);
    const form = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: `currentPassword=${encodeURIComponent(OWNER.password)}&newPassword=x`,
    });
    expect(form.statusCode).toBe(415);
    const cross = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { cookie, origin: 'https://evil.example' },
      payload: { currentPassword: OWNER.password, newPassword: NEW },
    });
    expect(cross.statusCode).toBe(403);
  });
});
