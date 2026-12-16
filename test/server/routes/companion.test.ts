import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { apiKeys, mappings } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';
import { planBuilders, ST } from '../../helpers/plans.js';

const { pco, sp } = useMockServers();
const { addPlan, seedServiceType } = planBuilders(pco, sp);

const NOW = new Date('2026-12-09T12:00:00Z');
const SUNDAY = new Date('2026-12-13T15:00:00Z');

let app: FastifyInstance;
let db: Db;
let cookie: string;

beforeEach(async () => {
  seedServiceType();
  ({ app, db } = await buildRouteTestApp({ now: NOW }));
  cookie = await setupOwner(app);
});

const asUser = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const withKey = (key: string, method: 'GET' | 'POST', url: string) => app.inject({ method, url, headers: { 'x-api-key': key } });

async function newKey(name = 'Companion') {
  const res = await asUser('POST', '/api/api-keys', { name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string; key: string; name: string; prefix: string }>();
}

async function connectedWithSetlist() {
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
  addPlan('p1', SUNDAY, ['1', '2']);
  const res = await asUser('POST', '/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ mapping: { id: string; name: string; spotifyPlaylistId: string } }>().mapping;
}

describe('API keys', () => {
  it('returns the key once; the list never includes the key or its hash', async () => {
    const k = await newKey();
    expect(k.key).toMatch(/^pps_/);
    expect(k.prefix).toBe(k.key.slice(0, 8));
    const list = await asUser('GET', '/api/api-keys');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([expect.objectContaining({ id: k.id, name: 'Companion', prefix: k.prefix, revokedAt: null })]);
    expect(list.body).not.toContain(k.key);
    expect(list.body).not.toContain(db.select().from(apiKeys).get()!.keyHash);
    expect(list.body).not.toMatch(/hash/i);
  });

  it('a revoked key gets 401; an unknown key gets 401', async () => {
    const k = await newKey();
    expect((await withKey(k.key, 'GET', '/api/status')).statusCode).toBe(200);
    expect((await asUser('DELETE', `/api/api-keys/${k.id}`)).statusCode).toBe(204);
    expect((await withKey(k.key, 'GET', '/api/status')).statusCode).toBe(401);
    expect((await withKey('pps_nope', 'GET', '/api/status')).statusCode).toBe(401);
    expect((await asUser('DELETE', '/api/api-keys/unknown')).statusCode).toBe(404);
  });

  it('managing keys needs a session (an API key cannot mint keys)', async () => {
    const k = await newKey();
    expect((await app.inject({ method: 'POST', url: '/api/api-keys', headers: { 'x-api-key': k.key }, payload: { name: 'x' } })).statusCode).toBe(401);
    expect((await withKey(k.key, 'GET', '/api/api-keys')).statusCode).toBe(401);
    expect((await asUser('POST', '/api/api-keys', { name: '' })).statusCode).toBe(400);
  });
});

describe('Companion endpoints with an API key', () => {
  it('an API key can refresh a playlist and refresh all, but gets 401 on /users and other admin routes', async () => {
    const m = await connectedWithSetlist();
    const { key } = await newKey();
    sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris = []; // drifted on Spotify
    const one = await withKey(key, 'POST', `/api/playlists/${m.id}/refresh`);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json()).toMatchObject({ mappingId: m.id, result: 'updated' });
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1', 'spotify:track:t2']);

    const all = await withKey(key, 'POST', '/api/refresh-all');
    expect(all.statusCode, all.body).toBe(200);
    expect(all.json()).toMatchObject({ trigger: 'api', status: 'ok', results: [expect.objectContaining({ mappingId: m.id })] });
    expect((await withKey(key, 'POST', '/api/sync/all')).statusCode).toBe(200);
    expect((await withKey(key, 'POST', `/api/sync/mappings/${m.id}`)).statusCode).toBe(200);

    for (const url of ['/api/users', '/api/review', '/api/settings', '/api/logs/audit', '/api/sync/runs', '/api/backups', '/api/mappings']) {
      expect((await withKey(key, 'GET', url)).statusCode, url).toBe(401);
    }
    expect((await withKey(key, 'POST', '/api/users/invites')).statusCode).toBe(401);
  });

  it('GET /status reports mappings, review count and connections', async () => {
    const m = await connectedWithSetlist();
    const { key } = await newKey();
    const res = await withKey(key, 'GET', '/api/status');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      mappings: [
        {
          id: m.id,
          name: m.name,
          type: 'setlist',
          enabled: true,
          state: 'ok',
          attentionReason: null,
          lastSyncedAt: NOW.toISOString(),
          trackCount: 2,
        },
      ],
      needsReview: 0,
      connections: { pco: { connected: true }, spotify: { connected: true, needsReconnect: false } },
    });
  });

  it('reports a setlist waiting for songs as ok, keeping the reason; other attention stays needs_attention', async () => {
    const m = await connectedWithSetlist();
    const { key } = await newKey();
    db.update(mappings).set({ state: 'needs_attention', attentionReason: 'waiting_for_songs' }).run();
    const status = (await withKey(key, 'GET', '/api/status')).json().mappings[0];
    expect(status).toMatchObject({ id: m.id, state: 'ok', attentionReason: 'waiting_for_songs' });
    const listed = (await withKey(key, 'GET', '/api/playlists')).json()[0];
    expect(listed).toMatchObject({ state: 'ok', attentionReason: 'waiting_for_songs' });

    db.update(mappings).set({ attentionReason: 'sync_error' }).run();
    expect((await withKey(key, 'GET', '/api/status')).json().mappings[0]).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
  });

  it('GET /status and GET /playlists make zero Spotify (or PCO) calls; track counts come from the last sync', async () => {
    const m = await connectedWithSetlist();
    const { key } = await newKey();
    sp.state.requests.length = 0;
    pco.state.requests.length = 0;
    const a = await withKey(key, 'GET', '/api/status');
    const b = await withKey(key, 'GET', '/api/status');
    await withKey(key, 'GET', '/api/playlists');
    expect(a.json().mappings[0].trackCount).toBe(2);
    expect(b.statusCode).toBe(200);
    expect(sp.state.requests).toEqual([]);
    expect(pco.state.requests).toEqual([]);

    // A no-op sync records the count too; a changed plan updates it.
    db.update(mappings).set({ lastTrackCount: null }).run();
    expect((await withKey(key, 'POST', `/api/playlists/${m.id}/refresh`)).json().result).toBe('unchanged');
    expect((await withKey(key, 'GET', '/api/status')).json().mappings[0].trackCount).toBe(2);
    pco.state.items['p1'] = pco.state.items['p1']!.slice(0, 1);
    expect((await withKey(key, 'POST', `/api/playlists/${m.id}/refresh`)).json().result).toBe('updated');
    expect((await withKey(key, 'GET', '/api/status')).json().mappings[0].trackCount).toBe(1);
  });

  it('GET /status works before anything is connected; GET /playlists lists mappings', async () => {
    const { key } = await newKey();
    const res = await withKey(key, 'GET', '/api/status');
    expect(res.json()).toEqual({
      mappings: [],
      needsReview: 0,
      connections: { pco: { connected: false }, spotify: { connected: false, needsReconnect: false } },
    });
    const m = await connectedWithSetlist();
    const pl = await withKey(key, 'GET', '/api/playlists');
    expect(pl.json()).toEqual([
      expect.objectContaining({
        id: m.id,
        spotifyPlaylistId: m.spotifyPlaylistId,
        spotifyUrl: `https://open.spotify.com/playlist/${m.spotifyPlaylistId}`,
        state: 'ok',
      }),
    ]);
  });

  it('unauthenticated calls get 401', async () => {
    for (const [method, url] of [
      ['GET', '/api/status'],
      ['GET', '/api/playlists'],
      ['POST', '/api/refresh-all'],
      ['POST', '/api/playlists/x/refresh'],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode, url).toBe(401);
    }
  });
});

describe('sync endpoints', () => {
  it('404s an unknown mapping; 409 (not 500) when PCO is not connected', async () => {
    const noPco = await asUser('POST', '/api/sync/all');
    expect(noPco.statusCode).toBe(409);
    expect(noPco.json().code).toBe('pco_not_connected');
    await connectedWithSetlist();
    expect((await asUser('POST', '/api/sync/mappings/unknown')).statusCode).toBe(404);
    expect((await asUser('POST', '/api/playlists/unknown/refresh')).statusCode).toBe(404);
  });

  it('a second sync-all while one runs gets the same in-flight run', async () => {
    await connectedWithSetlist();
    const [a, b] = await Promise.all([asUser('POST', '/api/sync/all'), asUser('POST', '/api/sync/all')]);
    expect(a.statusCode).toBe(200);
    expect(a.json().runId).toBe(b.json().runId);
  });

  it('a Spotify sign-in failure comes back as an error result, never a 500', async () => {
    const m = await connectedWithSetlist();
    sp.state.failRefresh = true;
    sp.state.validToken = 'something-else'; // current token rejected → refresh → invalid_grant
    const res = await asUser('POST', `/api/sync/mappings/${m.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ result: 'error', attentionReason: 'connection_broken' });
  });

  it('GET /sync/runs lists recent runs; GET /sync/runs/:id has per-mapping items', async () => {
    const m = await connectedWithSetlist();
    const run = (await asUser('POST', '/api/sync/all')).json<{ runId: string }>();
    const list = await asUser('GET', '/api/sync/runs?limit=1');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([expect.objectContaining({ id: run.runId, trigger: 'manual', status: 'ok' })]);
    const detail = await asUser('GET', `/api/sync/runs/${run.runId}`);
    expect(detail.json()).toMatchObject({
      id: run.runId,
      items: [{ mappingId: m.id, mappingName: m.name, result: 'unchanged', added: [], removed: [] }],
    });
    expect((await asUser('GET', '/api/sync/runs/nope')).statusCode).toBe(404);
    expect((await asUser('GET', '/api/sync/runs?limit=0')).statusCode).toBe(400);
  });
});
