import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { mappingPlanChoice, mappings, users } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import type { JsonApiResource } from '../../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';
import { SPOTIFY_API_BASE } from '../../mocks/spotify.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';

const { pco, sp, server } = useMockServers();

const ST = '100';
const HOUR = 3_600_000;
const NOW = new Date('2026-12-09T12:00:00Z'); // Wednesday

let app: FastifyInstance;
let db: Db;
let cookie: string;

beforeEach(async () => {
  pco.clearPco();
  pco.state.serviceTypes = [{ type: 'ServiceType', id: ST, attributes: { name: 'Sunday Morning' } }];
  ({ app, db } = await buildRouteTestApp({ now: NOW }));
  cookie = await setupOwner(app);
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

// ---- builders ----
const track = (id: string): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: `Song ${id}`, artists: ['Band'], album: 'Album', albumArtUrl: null, durationMs: 1, explicit: false,
});

function addPlan(id: string, start: Date, songIds: string[] = [], title: string | null = `Plan ${id}`) {
  (pco.state.plans[ST] ??= []).push({ type: 'Plan', id, attributes: { title, sort_date: start.toISOString() } });
  pco.state.planTimes[id] = [
    {
      type: 'PlanTime', id: `pt-${id}`,
      attributes: { time_type: 'service', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 1.5 * HOUR).toISOString() },
    },
  ];
  pco.state.items[id] = songIds.map((sid, i): JsonApiResource => {
    if (!pco.state.songs.some((s) => s.id === sid)) {
      pco.state.songs.push({ type: 'Song', id: sid, attributes: { title: `Song ${sid}`, author: null, ccli_number: null } });
      pco.state.attachments.song[sid] = [
        { type: 'Attachment', id: `att-${sid}`, attributes: { linked_url: `https://open.spotify.com/track/t${sid}` } },
      ];
      sp.state.catalog.push(track(`t${sid}`));
    }
    return {
      type: 'Item', id: `${id}-i${i}`,
      attributes: { sequence: i + 1, title: `Song ${sid}`, item_type: 'song' },
      relationships: { song: { data: { type: 'Song', id: sid } }, arrangement: { data: null } },
    };
  });
}

function addPlaylist(id: string, name: string, uris: string[] = [], isPublic = false) {
  sp.state.playlists.set(id, { ownerId: sp.state.me.id, name, public: isPublic, trackUris: uris, snapshotId: 'snap-0' });
}

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { cookie }, payload: payload as object });
const patch = (url: string, payload: unknown) => app.inject({ method: 'PATCH', url, headers: { cookie }, payload: payload as object });
const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
const row = (id: string) => db.select().from(mappings).where(eq(mappings.id, id)).get();

async function createSetlist(extra: object = {}) {
  const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ mapping: { id: string; spotifyPlaylistId: string; name: string; public: boolean }; sync: { result: string } }>();
}

describe('POST /api/mappings', () => {
  it('creates a private Spotify playlist by default with the default setlist name, then syncs', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1', '2']);
    const { mapping, sync } = await createSetlist();
    expect(mapping.name).toBe('Sunday Morning – Setlist');
    expect(mapping.public).toBe(false);
    const pl = sp.state.playlists.get(mapping.spotifyPlaylistId)!;
    expect(pl).toMatchObject({ name: 'Sunday Morning – Setlist', public: false });
    expect(sync.result).toBe('updated');
    expect(pl.trackUris).toEqual(['spotify:track:t1', 'spotify:track:t2']);
    expect(row(mapping.id)!.isPublic).toBe(false);
  });

  it('uses the songbook default name and honours an explicit name / public choice', async () => {
    const sb = await post('/api/mappings', { type: 'songbook', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(sb.json().mapping.name).toBe('Sunday Morning – Songbook');
    expect(sb.json().mapping).toMatchObject({ weeksBack: 8, weeksAhead: 4 });
    const named = await post('/api/mappings', {
      type: 'songbook', serviceTypeId: ST, playlist: { create: { name: 'Band Songs', public: true } }, confirmReplace: false, weeksBack: 6,
    });
    expect(named.json().mapping).toMatchObject({ name: 'Band Songs', public: true, weeksBack: 6 });
    expect(sp.state.playlists.get(named.json().mapping.spotifyPlaylistId)!.public).toBe(true);
  });

  it('names plan playlists after the plan title, else "<Service Type> – <date>"', async () => {
    addPlan('easter', new Date('2027-03-28T15:00:00Z'), [], 'Easter Sunday');
    addPlan('untitled', new Date('2027-01-03T03:00:00Z'), [], null); // Jan 2 evening in Chicago
    const a = await post('/api/mappings', { type: 'plan', serviceTypeId: ST, planId: 'easter', playlist: { create: {} }, confirmReplace: false });
    expect(a.statusCode, a.body).toBe(201);
    expect(a.json().mapping).toMatchObject({ name: 'Easter Sunday', planId: 'easter', planTitle: 'Easter Sunday' });
    const b = await post('/api/mappings', { type: 'plan', serviceTypeId: ST, planId: 'untitled', playlist: { create: {} }, confirmReplace: false });
    expect(b.json().mapping.name).toBe('Sunday Morning – 2027-01-02');
  });

  it('400s an unknown service type / plan, a plan mapping without planId, and a bad body', async () => {
    expect((await post('/api/mappings', { type: 'setlist', serviceTypeId: '999', playlist: { create: {} }, confirmReplace: false })).json().code).toBe(
      'unknown_service_type',
    );
    expect((await post('/api/mappings', { type: 'plan', serviceTypeId: ST, planId: '404', playlist: { create: {} }, confirmReplace: false })).json().code).toBe(
      'unknown_plan',
    );
    expect((await post('/api/mappings', { type: 'plan', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false })).statusCode).toBe(400);
    expect((await post('/api/mappings', { type: 'nope', serviceTypeId: ST, playlist: {} })).statusCode).toBe(400);
    expect(db.select().from(mappings).all()).toEqual([]);
    expect(sp.state.playlists.size).toBe(0);
  });

  it('rejects reusing a playlist that another mapping uses (409)', async () => {
    const { mapping } = await createSetlist();
    const res = await post('/api/mappings', {
      type: 'songbook', serviceTypeId: ST, playlist: { existingId: mapping.spotifyPlaylistId }, confirmReplace: true,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'playlist_in_use', mappingId: mapping.id });
    expect(db.select().from(mappings).all()).toHaveLength(1);
  });

  it('requires confirmReplace for an existing playlist with tracks (400 with trackCount)', async () => {
    sp.state.catalog.push(track('x1'), track('x2'));
    addPlaylist('existing1', 'Old Worship', ['spotify:track:x1', 'spotify:track:x2'], true);
    const body = { type: 'songbook', serviceTypeId: ST, playlist: { existingId: 'existing1' } };
    const res = await post('/api/mappings', { ...body, confirmReplace: false });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'confirm_replace_required', trackCount: 2 });
    expect(db.select().from(mappings).all()).toEqual([]);

    const ok = await post('/api/mappings', { ...body, confirmReplace: true });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().mapping).toMatchObject({ name: 'Old Worship', public: true, spotifyPlaylistId: 'existing1' });
  });

  it('accepts an empty existing playlist without confirmation; refuses one the account does not own', async () => {
    addPlaylist('empty1', 'Empty');
    expect((await post('/api/mappings', { type: 'songbook', serviceTypeId: ST, playlist: { existingId: 'empty1' }, confirmReplace: false })).statusCode).toBe(201);
    sp.state.playlists.set('theirs', { ownerId: 'someone_else', name: 'Theirs', public: true, trackUris: [], snapshotId: 'snap-0' });
    const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { existingId: 'theirs' }, confirmReplace: true });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('playlist_not_owned');
  });

  it('keeps the mapping when the follow-up sync hits a Spotify outage', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1']);
    server.use(http.get(`${SPOTIFY_API_BASE}/v1/playlists/:id`, () => HttpResponse.json({}, { status: 503 })));
    const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(res.statusCode).toBe(201);
    expect(res.json().sync).toMatchObject({ result: 'error' });
    expect(row(res.json().mapping.id)).toBeDefined();
  });

  it('turns a lost race on the playlist unique index into the same 409 with mappingId', async () => {
    addPlaylist('raced', 'Raced');
    let racer: string | undefined;
    // Another mapping grabs the playlist after the in-use pre-check, while Spotify is being asked about it.
    server.use(
      http.get(`${SPOTIFY_API_BASE}/v1/me/playlists`, () => {
        if (!racer) {
          racer = 'racer-mapping';
          db.insert(mappings).values({ id: racer, type: 'songbook', name: 'Racer', serviceTypeId: ST, spotifyPlaylistId: 'raced' }).run();
        }
        return undefined; // fall through to the mock
      }),
    );
    const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { existingId: 'raced' }, confirmReplace: false });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'playlist_in_use', mappingId: 'racer-mapping' });
    expect(db.select().from(mappings).all()).toHaveLength(1);
  });

  it('503s (and stores nothing) when Spotify is down while creating the playlist', async () => {
    server.use(http.post(`${SPOTIFY_API_BASE}/v1/me/playlists`, () => HttpResponse.json({}, { status: 503 })));
    const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('spotify_unavailable');
    expect(db.select().from(mappings).all()).toEqual([]);
  });
});

describe('GET /api/mappings and /api/spotify/playlists', () => {
  it('shows a PCO service type rename on the next GET while the mapping ID stays the same', async () => {
    const { mapping } = await createSetlist();
    const before = (await get('/api/mappings')).json();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ id: mapping.id, serviceTypeId: ST, serviceTypeName: 'Sunday Morning' });

    pco.state.serviceTypes[0]!.attributes.name = 'Sunday Gathering';
    const after = (await get('/api/mappings')).json();
    expect(after[0]).toMatchObject({ id: mapping.id, serviceTypeId: ST, serviceTypeName: 'Sunday Gathering' });
    expect(row(mapping.id)!.serviceTypeId).toBe(ST);
  });

  it('marks own playlists that a mapping uses', async () => {
    addPlaylist('free1', 'Free');
    const { mapping } = await createSetlist();
    const list = (await get('/api/spotify/playlists')).json<{ id: string; inUseByMappingId: string | null }[]>();
    expect(list.find((p) => p.id === 'free1')!.inUseByMappingId).toBeNull();
    expect(list.find((p) => p.id === mapping.spotifyPlaylistId)!.inUseByMappingId).toBe(mapping.id);
  });
});

describe('changing mappings', () => {
  it('PATCH pushes name and visibility to Spotify', async () => {
    const { mapping } = await createSetlist();
    const res = await patch(`/api/mappings/${mapping.id}`, { name: 'Sunday Set', public: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().mapping).toMatchObject({ name: 'Sunday Set', public: true });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)).toMatchObject({ name: 'Sunday Set', public: true });
  });

  it('PATCH swap follows the create rules and leaves the old playlist untouched', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1']);
    const { mapping } = await createSetlist();
    const oldId = mapping.spotifyPlaylistId;
    const oldTracks = [...sp.state.playlists.get(oldId)!.trackUris];
    sp.state.catalog.push(track('x1'));
    addPlaylist('target', 'Target', ['spotify:track:x1']);

    const unconfirmed = await patch(`/api/mappings/${mapping.id}`, { playlist: { existingId: 'target' } });
    expect(unconfirmed.json()).toMatchObject({ code: 'confirm_replace_required', trackCount: 1 });

    const other = await createSetlist();
    const inUse = await patch(`/api/mappings/${mapping.id}`, { playlist: { existingId: other.mapping.spotifyPlaylistId }, confirmReplace: true });
    expect(inUse.statusCode).toBe(409);

    const swapped = await patch(`/api/mappings/${mapping.id}`, { playlist: { existingId: 'target' }, confirmReplace: true });
    expect(swapped.statusCode, swapped.body).toBe(200);
    expect(swapped.json().mapping).toMatchObject({ id: mapping.id, spotifyPlaylistId: 'target', name: 'Target' });
    expect(swapped.json().sync).not.toBeNull();
    expect(sp.state.playlists.get(oldId)).toMatchObject({ name: 'Sunday Morning – Setlist', trackUris: oldTracks });
    expect(sp.state.playlists.get('target')!.trackUris).toEqual(['spotify:track:t1']);
  });

  it('PATCH 404s an unknown mapping and 400s an invalid body', async () => {
    expect((await patch('/api/mappings/nope', { name: 'x' })).statusCode).toBe(404);
    const { mapping } = await createSetlist();
    expect((await patch(`/api/mappings/${mapping.id}`, { weeksBack: -1 })).statusCode).toBe(400);
    expect((await patch(`/api/mappings/${mapping.id}`, { bogus: 1 })).statusCode).toBe(400);
  });

  it('DELETE removes only the mapping; the Spotify playlist stays', async () => {
    const { mapping } = await createSetlist();
    const res = await app.inject({ method: 'DELETE', url: `/api/mappings/${mapping.id}`, headers: { cookie } });
    expect(res.statusCode).toBe(204);
    expect(row(mapping.id)).toBeUndefined();
    expect(sp.state.playlists.has(mapping.spotifyPlaylistId)).toBe(true);
  });

  it('recreate-playlist makes a new playlist with the mapping name and visibility, then syncs', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1']);
    const { mapping } = await createSetlist({ playlist: { create: { name: 'Keep Me', public: true } } });
    expect((await post(`/api/mappings/${mapping.id}/recreate-playlist`, {})).statusCode).toBe(409); // not missing

    sp.state.playlists.delete(mapping.spotifyPlaylistId);
    db.update(mappings).set({ state: 'needs_attention', attentionReason: 'playlist_missing' }).where(eq(mappings.id, mapping.id)).run();
    const res = await post(`/api/mappings/${mapping.id}/recreate-playlist`, {});
    expect(res.statusCode, res.body).toBe(200);
    const newId = res.json().mapping.spotifyPlaylistId;
    expect(newId).not.toBe(mapping.spotifyPlaylistId);
    expect(sp.state.playlists.get(newId)).toMatchObject({ name: 'Keep Me', public: true, trackUris: ['spotify:track:t1'] });
    expect(res.json().mapping).toMatchObject({ state: 'ok', attentionReason: null });
  });

  it('pins a setlist to a future plan and unpins it', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1']);
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2']);
    const { mapping } = await createSetlist();
    const pin = await post(`/api/mappings/${mapping.id}/pin`, { planId: 'p2' });
    expect(pin.statusCode, pin.body).toBe(200);
    expect(pin.json().mapping.pinnedPlanId).toBe('p2');
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t2']);
    const unpin = await post(`/api/mappings/${mapping.id}/pin`, { planId: null });
    expect(unpin.json().mapping.pinnedPlanId).toBeNull();

    addPlan('old', new Date('2026-12-01T15:00:00Z'));
    expect((await post(`/api/mappings/${mapping.id}/pin`, { planId: 'old' })).json().code).toBe('plan_ended');
  });

  it('choose-plan stores the choice for that local day and resolves the duplicate', async () => {
    addPlan('a', new Date('2026-12-13T15:00:00Z'), ['1']);
    addPlan('b', new Date('2026-12-13T17:00:00Z'), ['2']);
    const { mapping, sync } = await createSetlist();
    expect(sync).toMatchObject({ result: 'skipped', attentionReason: 'choose_plan' });
    const res = await post(`/api/mappings/${mapping.id}/choose-plan`, { planId: 'b' });
    expect(res.statusCode, res.body).toBe(200);
    expect(db.select().from(mappingPlanChoice).all()).toMatchObject([{ mappingId: mapping.id, planDate: '2026-12-13', chosenPlanId: 'b' }]);
    expect(res.json().sync).toMatchObject({ result: 'updated' });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t2']);
  });

  it('stores the same-day candidate plans the sync found, serves them, and clears them once resolved', async () => {
    addPlan('a', new Date('2026-12-13T15:00:00Z'), ['1'], 'Early');
    addPlan('b', new Date('2026-12-13T17:00:00Z'), ['2'], null);
    addPlan('c', new Date('2026-12-20T15:00:00Z'), ['3']);
    const { mapping } = await createSetlist();
    expect(JSON.parse(row(mapping.id)!.candidatePlansJson!)).toHaveLength(2);
    const view = (await get(`/api/mappings/${mapping.id}`)).json();
    expect(view).toMatchObject({
      attentionReason: 'choose_plan',
      attentionPlan: null,
      candidatePlans: [
        { id: 'a', title: 'Early', date: '2026-12-13', time: '2026-12-13T15:00:00.000Z' },
        { id: 'b', title: null, date: '2026-12-13', time: '2026-12-13T17:00:00.000Z' },
      ],
    });
    expect((await post(`/api/mappings/${mapping.id}/choose-plan`, { planId: 'a' })).statusCode).toBe(200);
    expect((await get(`/api/mappings/${mapping.id}`)).json()).toMatchObject({ state: 'ok', attentionPlan: null, candidatePlans: null });
  });

  it('choose-plan rejects a plan that is not one of the stored candidates', async () => {
    addPlan('a', new Date('2026-12-13T15:00:00Z'), ['1']);
    addPlan('b', new Date('2026-12-13T17:00:00Z'), ['2']);
    addPlan('c', new Date('2026-12-20T15:00:00Z'), ['3']);
    const { mapping } = await createSetlist();
    for (const planId of ['c', 'zzz']) {
      const res = await post(`/api/mappings/${mapping.id}/choose-plan`, { planId });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().code).toBe('not_a_candidate');
    }
    expect(db.select().from(mappingPlanChoice).all()).toEqual([]);
  });

  it('stores the plan a setlist or plan playlist is waiting on', async () => {
    addPlan('a', new Date('2026-12-13T15:00:00Z'), [], 'Advent 3');
    const { mapping, sync } = await createSetlist();
    expect(sync).toMatchObject({ attentionReason: 'waiting_for_songs' });
    expect((await get(`/api/mappings/${mapping.id}`)).json()).toMatchObject({
      attentionPlan: { id: 'a', title: 'Advent 3', date: '2026-12-13', time: '2026-12-13T15:00:00.000Z' },
      candidatePlans: null,
    });
    const plan = await post('/api/mappings', { type: 'plan', serviceTypeId: ST, planId: 'a', playlist: { create: {} }, confirmReplace: false });
    expect(plan.statusCode, plan.body).toBe(201);
    expect(plan.json().mapping).toMatchObject({ attentionReason: 'waiting_for_songs', attentionPlan: { id: 'a', title: 'Advent 3' } });
    // Songs arrive: the next sync clears it.
    addPlan('a2', new Date('2026-12-13T15:00:00Z'), ['4']);
    pco.state.items['a'] = pco.state.items['a2']!;
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'a2');
    expect((await post(`/api/sync/mappings/${mapping.id}`, {})).json()).toMatchObject({ state: 'ok' });
    expect((await get(`/api/mappings/${mapping.id}`)).json()).toMatchObject({ attentionPlan: null, candidatePlans: null });
  });

  it('audits every mutation with the signed-in user as actor', async () => {
    addPlan('a', new Date('2026-12-13T15:00:00Z'), ['1']);
    const userId = db.select().from(users).get()!.id;
    const { mapping } = await createSetlist();
    await patch(`/api/mappings/${mapping.id}`, { name: 'Renamed' });
    await post(`/api/mappings/${mapping.id}/pin`, { planId: 'a' });
    // choose-plan only accepts a plan the last sync offered as a candidate.
    db.update(mappings)
      .set({ candidatePlansJson: JSON.stringify([{ id: 'a', title: 'Plan a', date: '2026-12-13', time: '2026-12-13T15:00:00.000Z' }]) })
      .where(eq(mappings.id, mapping.id))
      .run();
    await post(`/api/mappings/${mapping.id}/choose-plan`, { planId: 'a' });
    db.update(mappings).set({ attentionReason: 'playlist_missing' }).where(eq(mappings.id, mapping.id)).run();
    await post(`/api/mappings/${mapping.id}/recreate-playlist`, {});
    await app.inject({ method: 'DELETE', url: `/api/mappings/${mapping.id}`, headers: { cookie } });

    const entries = queryAudit(db, { targetId: mapping.id, limit: 100 }).items.filter((e) => e.action.startsWith('mapping.'));
    const byUser = entries.filter((e) => e.actor.kind === 'user' && e.actor.userId === userId).map((e) => e.action);
    expect(byUser.sort()).toEqual(
      ['mapping.created', 'mapping.deleted', 'mapping.pinned', 'mapping.plan_chosen', 'mapping.updated', 'mapping.updated'].sort(),
    );
  });
});
