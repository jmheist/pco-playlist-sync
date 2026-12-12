import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { audit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { buildRouteTestApp, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

let app: FastifyInstance;
let db: Db;
let cookie: string;

beforeEach(async () => {
  ({ app, db } = await buildRouteTestApp());
  cookie = await setupOwner(app);
});

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });

function seed(n: number) {
  for (let i = 0; i < n; i++) {
    audit(db, { actor: { kind: 'system' }, action: 'sync.run', targetType: 'sync_run', targetId: `run-${i}`, after: { i } });
  }
}

describe('GET /api/logs/audit', () => {
  it('pages with limit and cursor and filters by action', async () => {
    seed(5);
    const p1 = await get('/api/logs/audit?action=sync.run&limit=3');
    expect(p1.statusCode, p1.body).toBe(200);
    const b1 = p1.json<{ items: { targetId: string }[]; nextCursor: string }>();
    expect(b1.items.map((e) => e.targetId)).toHaveLength(3);
    const p2 = await get(`/api/logs/audit?action=sync.run&limit=3&cursor=${b1.nextCursor}`);
    const b2 = p2.json<{ items: { targetId: string }[]; nextCursor: string | null }>();
    expect(b2.items).toHaveLength(2);
    expect(b2.nextCursor).toBeNull();
    expect(new Set([...b1.items, ...b2.items].map((e) => e.targetId)).size).toBe(5);
  });

  it('defaults limit to 100 and rejects limits outside 1..500', async () => {
    seed(101);
    const res = await get('/api/logs/audit?action=sync.run');
    expect(res.json().items).toHaveLength(100);
    expect(res.json().nextCursor).not.toBeNull();
    for (const l of ['0', '501', '-1', 'abc', '1.5']) expect((await get(`/api/logs/audit?limit=${l}`)).statusCode, l).toBe(400);
    expect((await get('/api/logs/audit?limit=500')).statusCode).toBe(200);
  });

  it('400s a malformed cursor', async () => {
    const bogus = [
      'not a cursor!',
      Buffer.from('nocolon').toString('base64url'),
      Buffer.from('abc:id').toString('base64url'),
      Buffer.from('123:').toString('base64url'),
    ];
    for (const c of bogus) {
      const res = await get(`/api/logs/audit?cursor=${encodeURIComponent(c)}`);
      expect(res.statusCode, c).toBe(400);
      expect(res.json().code).toBe('invalid_request');
    }
    expect((await get('/api/logs/audit?from=not-a-date')).statusCode).toBe(400);
  });

  it('requires a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/logs/audit' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/logs/audit.csv' })).statusCode).toBe(401);
  });
});

describe('GET /api/logs/audit.csv', () => {
  it('downloads the filtered log as CSV', async () => {
    seed(2);
    audit(db, { actor: { kind: 'system' }, action: 'settings.changed', targetId: '=HYPERLINK("x")' });
    const res = await get('/api/logs/audit.csv?action=settings.changed');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="audit-log-2026-12-09.csv"');
    const lines = res.body.trimEnd().split('\r\n');
    expect(lines[0]).toBe('id,created_at,actor_kind,actor_id,action,target_type,target_id,before,after');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`); // formula-neutralised
    const all = await get('/api/logs/audit.csv');
    expect(all.body.trimEnd().split('\r\n').length).toBeGreaterThanOrEqual(4);
  });
});
