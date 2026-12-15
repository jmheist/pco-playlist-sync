import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { mappings, settings as settingsTable } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import { PCO_API_VERSION, type JsonApiResource } from '../../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';

const { pco, sp } = useMockServers();

const ST = '100';
const NOW = new Date('2026-12-09T12:00:00Z');
const RETIRED = '2030-01-01'; // the mock answers unsupported_version_error for anything older than this

let app: FastifyInstance;
let db: Db;
let cookie: string;

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers: { cookie }, payload });
const putPco = (appId: string, secret: string) =>
  app.inject({ method: 'PUT', url: '/api/connections/pco', headers: { cookie }, payload: { appId, secret } });
const storedOrgId = () => db.select().from(settingsTable).where(eq(settingsTable.key, 'pcoOrgId')).get()?.valueJson ?? null;
const otherOrg = (): JsonApiResource => ({ type: 'Organization', id: '999', attributes: { name: 'Another Church', time_zone: 'America/Chicago' } });

const track = (id: string): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: `Song ${id}`, artists: ['Band'], album: 'Album', albumArtUrl: null, durationMs: 1, explicit: false,
});

/** One upcoming plan with two songs whose Spotify links resolve, and a setlist mapping synced from it. */
async function createSyncedSetlist() {
  const start = new Date('2026-12-13T15:00:00Z');
  pco.state.serviceTypes = [{ type: 'ServiceType', id: ST, attributes: { name: 'Sunday Morning' } }];
  pco.state.plans[ST] = [{ type: 'Plan', id: 'p1', attributes: { title: 'Plan p1', sort_date: start.toISOString() } }];
  pco.state.planTimes.p1 = [
    { type: 'PlanTime', id: 'pt-p1', attributes: { time_type: 'service', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 5_400_000).toISOString() } },
  ];
  pco.state.items.p1 = ['1', '2'].map((sid, i): JsonApiResource => {
    pco.state.songs.push({ type: 'Song', id: sid, attributes: { title: `Song ${sid}`, author: null, ccli_number: null } });
    pco.state.attachments.song[sid] = [{ type: 'Attachment', id: `att-${sid}`, attributes: { linked_url: `https://open.spotify.com/track/t${sid}` } }];
    sp.state.catalog.push(track(`t${sid}`));
    return {
      type: 'Item', id: `p1-i${i}`, attributes: { sequence: i + 1, title: `Song ${sid}`, item_type: 'song' },
      relationships: { song: { data: { type: 'Song', id: sid } }, arrangement: { data: null } },
    };
  });
  const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
  expect(res.statusCode, res.body).toBe(201);
  const { mapping } = res.json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
  expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1', 'spotify:track:t2']);
  return mapping;
}

beforeEach(async () => {
  pco.clearPco();
  ({ app, db } = await buildRouteTestApp({ now: NOW }));
  cookie = await setupOwner(app);
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

describe('Planning Center API version', () => {
  it(`asks for Services ${PCO_API_VERSION} on every request, whatever the token's own setting`, async () => {
    expect(PCO_API_VERSION).toBe('2018-11-01');
    await createSyncedSetlist();
    await get('/api/connections');
    expect(pco.state.apiVersions.length).toBeGreaterThan(3);
    expect(new Set(pco.state.apiVersions)).toEqual(new Set([PCO_API_VERSION]));
  });

  it('reports a retired version as "update the app", not as bad credentials', async () => {
    pco.state.minApiVersion = RETIRED;
    const conns = (await get('/api/connections')).json();
    expect(conns.pco).toMatchObject({ connected: true, needsReconnect: false, versionUnsupported: true });
  });

  it('a retired version stops the sync without touching any Spotify playlist', async () => {
    const mapping = await createSyncedSetlist();
    const before = [...sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris];
    pco.state.minApiVersion = RETIRED;

    const run = await post('/api/sync/all');
    expect(run.statusCode, run.body).toBe(200);
    expect(run.json()).toMatchObject({ status: 'error', error: expect.stringContaining(`API version ${PCO_API_VERSION}`) });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris).toEqual(before);
    expect(db.select().from(mappings).where(eq(mappings.id, mapping.id)).get()).toMatchObject({
      state: 'needs_attention',
      attentionReason: 'sync_error',
      spotifyPlaylistId: mapping.spotifyPlaylistId,
      serviceTypeId: ST,
    });

    // Once the app speaks a supported version again (here: the retirement is lifted), the next sync recovers by itself.
    pco.state.minApiVersion = null;
    expect((await post('/api/sync/all')).json()).toMatchObject({ status: 'ok' });
    expect(db.select().from(mappings).where(eq(mappings.id, mapping.id)).get()).toMatchObject({ state: 'ok' });
  });

  it('saving credentials while the version is retired explains it and changes nothing', async () => {
    pco.state.minApiVersion = RETIRED;
    const res = await putPco('new-app', 'new-secret');
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ code: 'pco_version_unsupported' });
    pco.state.minApiVersion = null;
    expect((await get('/api/connections')).json().pco).toMatchObject({ connected: true, orgName: 'Riverside Example Church' });
  });
});

describe('replacing Planning Center credentials', () => {
  it('a new token for the same organization keeps every mapping and its links', async () => {
    const mapping = await createSyncedSetlist();
    const before = db.select().from(mappings).where(eq(mappings.id, mapping.id)).get();

    const res = await putPco('rotated-app', 'rotated-secret');
    expect(res.statusCode, res.body).toBe(200);
    expect(db.select().from(mappings).all()).toEqual([before]);
    expect((await post('/api/sync/all')).json()).toMatchObject({ status: 'ok' });
    expect(db.select().from(mappings).where(eq(mappings.id, mapping.id)).get()).toMatchObject({
      state: 'ok',
      serviceTypeId: ST,
      spotifyPlaylistId: mapping.spotifyPlaylistId,
    });
  });

  it('refuses a token for a different organization while playlists depend on the current one', async () => {
    const mapping = await createSyncedSetlist();
    const before = db.select().from(mappings).all();
    pco.state.org = otherOrg();

    const res = await putPco('other-app', 'other-secret');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'pco_org_mismatch' });
    expect(res.json().error).toContain('Another Church');
    expect(db.select().from(mappings).all()).toEqual(before);
    expect(storedOrgId()).toBe(JSON.stringify('1'));
    expect(mapping.id).toBeTruthy();
    const refused = queryAudit(db, { limit: 50 }).items.filter((i) => i.action === 'connection.pco_refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ targetType: 'pco', targetId: '999', after: { orgName: 'Another Church' } });
  });

  it('allows switching organization when no playlist depends on it yet', async () => {
    expect(storedOrgId()).toBe(JSON.stringify('1'));
    pco.state.org = otherOrg();
    const res = await putPco('other-app', 'other-secret');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ orgName: 'Another Church' });
    expect(storedOrgId()).toBe(JSON.stringify('999'));
  });

  it('learns the organization of an install that predates the check', async () => {
    db.delete(settingsTable).where(eq(settingsTable.key, 'pcoOrgId')).run();
    expect((await get('/api/connections')).statusCode).toBe(200);
    expect(storedOrgId()).toBe(JSON.stringify('1'));
  });
});
