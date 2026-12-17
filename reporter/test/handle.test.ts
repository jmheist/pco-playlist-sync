import { describe, expect, it } from 'vitest';
import { handle, runScheduled } from '../src/index.js';
import { MemoryStore } from '../src/store.js';
import { ID, report } from './helpers.js';

const env = { STATS_PASSWORD: 'hunter2' };
const NOW = Date.UTC(2026, 11, 16, 12);
const HOUR = 3_600_000;
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://w.test/v1/report', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
const basic = (user: string, pass: string) => ({ authorization: `Basic ${btoa(`${user}:${pass}`)}` });

describe('POST /v1/report', () => {
  it('stores a valid report (204)', async () => {
    const store = new MemoryStore();
    const res = await handle(post(report()), env, store, NOW);
    expect(res.status).toBe(204);
    expect(store.rows).toEqual([{ receivedAt: NOW, installId: ID, appVersion: '0.0.0-beta.26', body: report() }]);
  });
  it('rate-limits a second report within 20 h, then accepts one 21 h later', async () => {
    const store = new MemoryStore();
    expect((await handle(post(report()), env, store, NOW)).status).toBe(204);
    expect((await handle(post(report()), env, store, NOW + 19 * HOUR)).status).toBe(429);
    expect((await handle(post(report()), env, store, NOW + 21 * HOUR)).status).toBe(204);
    expect(store.rows).toHaveLength(2);
  });
  it('lets exactly one of two simultaneous reports from one install through', async () => {
    const store = new MemoryStore();
    const results = await Promise.all([handle(post(report()), env, store, NOW), handle(post(report()), env, store, NOW)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 429]);
    expect(store.rows).toHaveLength(1);
  });
  it('rejects invalid bodies (400)', async () => {
    const store = new MemoryStore();
    expect((await handle(post({ ...report(), extra: 1 }), env, store, NOW)).status).toBe(400);
    expect((await handle(post('not json'), env, store, NOW)).status).toBe(400);
    expect(store.rows).toHaveLength(0);
  });
  it('rejects an oversized body (413), by actual length', async () => {
    const store = new MemoryStore();
    const res = await handle(post(JSON.stringify({ pad: 'x'.repeat(9000) })), env, store, NOW);
    expect(res.status).toBe(413);
  });
  it('rejects by declared Content-Length (413)', async () => {
    const res = await handle(post(report(), { 'content-length': '9000' }), env, new MemoryStore(), NOW);
    expect(res.status).toBe(413);
  });
  it('never stores the sender IP or country', async () => {
    const store = new MemoryStore();
    await handle(post(report(), { 'CF-Connecting-IP': '203.0.113.77', 'CF-IPCountry': 'QXQ' }), env, store, NOW);
    const stored = JSON.stringify(store.rows);
    expect(stored).not.toContain('203.0.113.77');
    expect(stored).not.toContain('QXQ');
  });
  it('only accepts POST', async () => {
    const res = await handle(new Request('https://w.test/v1/report'), env, new MemoryStore(), NOW);
    expect(res.status).toBe(405);
  });
});

describe('GET /', () => {
  const get = (headers: Record<string, string> = {}) => new Request('https://w.test/', { headers });
  it('401 with a challenge without auth', async () => {
    const res = await handle(get(), env, new MemoryStore(), NOW);
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('Basic');
  });
  it('401 for a wrong password or wrong user', async () => {
    expect((await handle(get(basic('jacob', 'nope')), env, new MemoryStore(), NOW)).status).toBe(401);
    expect((await handle(get(basic('bob', 'hunter2')), env, new MemoryStore(), NOW)).status).toBe(401);
    expect((await handle(get({ authorization: 'Basic !!!' }), env, new MemoryStore(), NOW)).status).toBe(401);
  });
  it('401 when no password is configured', async () => {
    const res = await handle(get(basic('jacob', '')), { STATS_PASSWORD: '' }, new MemoryStore(), NOW);
    expect(res.status).toBe(401);
  });
  it('200 HTML with the right password', async () => {
    const res = await handle(get(basic('jacob', 'hunter2')), env, new MemoryStore(), NOW);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Active installs');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('routing and cron', () => {
  it('404 for any other path', async () => {
    expect((await handle(new Request('https://w.test/admin'), env, new MemoryStore(), NOW)).status).toBe(404);
  });
  it('the daily cron deletes reports older than 400 days', async () => {
    const store = new MemoryStore();
    const old = NOW - 401 * 86_400_000;
    const calls: number[] = [];
    const orig = store.deleteBefore.bind(store);
    store.deleteBefore = async (ms) => { calls.push(ms); return orig(ms); };
    store.rows.push({ receivedAt: old, installId: ID, appVersion: '1', body: report() });
    store.rows.push({ receivedAt: NOW, installId: 'b', appVersion: '1', body: report() });
    expect(await runScheduled(store, NOW)).toBe(1);
    expect(calls).toEqual([NOW - 400 * 86_400_000]);
    expect(store.rows).toHaveLength(1);
  });
});
