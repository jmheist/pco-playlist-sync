import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { users } from '../../../src/server/db/schema.js';
import { buildRouteTestApp, OWNER, sessionCookieOf, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

let app: FastifyInstance;
let db: Db;
let owner: string;

beforeEach(async () => {
  ({ app, db } = await buildRouteTestApp());
  owner = await setupOwner(app);
});

const req = (cookie: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

/** Invites and signs up an admin; returns its id and session cookie. */
async function addAdmin(email = 'admin@example.org') {
  const inv = await req(owner, 'POST', '/api/users/invites');
  expect(inv.statusCode, inv.body).toBe(201);
  const { url } = inv.json<{ url: string; expiresAt: string }>();
  const token = url.split('/invite/')[1]!;
  const acc = await app.inject({ method: 'POST', url: `/api/invites/${token}/accept`, payload: { email, password: 'another long password' } });
  expect(acc.statusCode, acc.body).toBe(201);
  return { id: acc.json<{ id: string }>().id, cookie: sessionCookieOf(acc) };
}

const ownerId = () => db.select().from(users).all().find((u) => u.role === 'owner')!.id;

describe('users', () => {
  it('GET /users lists public fields only, never password hashes', async () => {
    await addAdmin();
    const res = await req(owner, 'GET', '/api/users');
    expect(res.statusCode).toBe(200);
    const list = res.json<Record<string, unknown>[]>();
    expect(list.map((u) => [u.email, u.role])).toEqual([
      [OWNER.email, 'owner'],
      ['admin@example.org', 'admin'],
    ]);
    for (const u of list) expect(Object.keys(u).sort()).toEqual(['createdAt', 'email', 'id', 'lastLoginAt', 'role']);
    expect(res.body).not.toContain('$argon2');
  });

  it('invites use the public URL when configured and expire in 7 days', async () => {
    ({ app, db } = await buildRouteTestApp({ config: { publicUrl: 'https://sync.example.org/' } }));
    owner = await setupOwner(app);
    const res = await req(owner, 'POST', '/api/users/invites');
    expect(res.json().url).toMatch(/^https:\/\/sync\.example\.org\/invite\/[A-Za-z0-9_-]+$/);
    expect(new Date(res.json().expiresAt).getTime() - new Date('2026-12-09T12:00:00Z').getTime()).toBe(7 * 86_400_000);
  });

  it('a non-owner gets 403 on delete-user, transfer and reset-password; the owner can do all three', async () => {
    const admin = await addAdmin();
    const other = await addAdmin('other@example.org');
    expect((await req(admin.cookie, 'DELETE', `/api/users/${other.id}`)).statusCode).toBe(403);
    expect((await req(admin.cookie, 'DELETE', `/api/users/${ownerId()}`)).statusCode).toBe(403);
    expect((await req(admin.cookie, 'POST', `/api/users/${admin.id}/transfer-ownership`)).statusCode).toBe(403);
    expect((await req(admin.cookie, 'POST', `/api/users/${other.id}/reset-password`)).statusCode).toBe(403);
    expect(db.select().from(users).all()).toHaveLength(3);

    const reset = await req(owner, 'POST', `/api/users/${other.id}/reset-password`);
    expect(reset.statusCode).toBe(200);
    const { tempPassword } = reset.json<{ tempPassword: string }>();
    expect(tempPassword.length).toBeGreaterThanOrEqual(12);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'other@example.org', password: tempPassword } });
    expect(login.statusCode).toBe(200);

    expect((await req(owner, 'DELETE', `/api/users/${other.id}`)).statusCode).toBe(204);
    expect((await req(owner, 'DELETE', `/api/users/${other.id}`)).statusCode).toBe(404);
    expect((await req(owner, 'DELETE', `/api/users/${ownerId()}`)).statusCode).toBe(403); // nobody removes the owner

    expect((await req(owner, 'POST', `/api/users/${admin.id}/transfer-ownership`)).statusCode).toBe(200);
    expect(ownerId()).toBe(admin.id);
    expect(queryAudit(db, { action: 'owner.transferred', limit: 5 }).items).toHaveLength(1);
  });

  it('requires a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/users' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/api/users/x' })).statusCode).toBe(401);
  });
});
