import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { mappings, songMatches } from '../../../src/server/db/schema.js';
import { SPOTIFY_API_BASE } from '../../mocks/spotify.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';
import { planBuilders, ST, track } from '../../helpers/plans.js';

const { pco, sp, server } = useMockServers();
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
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
const post = (url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });

async function createSetlist() {
  const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ mapping: { id: string; spotifyPlaylistId: string; name: string } }>().mapping;
}

/** Song 1 resolves via its PCO link; song 2 ("Obscure Hymn") has no link and nothing in the catalog matches the search. */
async function setlistWithUnmatchedSong() {
  addPlan('p1', SUNDAY, ['1', { id: '2', link: null, title: 'Obscure Hymn' }]);
  const m = await createSetlist();
  expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1']);
  return m;
}

describe('GET /api/review', () => {
  it('lists songs needing review with the mappings that use them, and counts them', async () => {
    const m = await setlistWithUnmatchedSong();
    const items = (await get('/api/review')).json<{ songId: string; reason: string; usedBy: unknown[] }[]>();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ songId: '2', arrangementId: null, reason: 'no_match', usedBy: [{ mappingId: m.id, name: m.name }] });
    expect((await get('/api/review/count')).json()).toEqual({ count: 1 });
  });

  it('requires a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/review' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/review/count' })).statusCode).toBe(401);
  });
});

describe('GET /api/review/search', () => {
  it('returns only non-explicit tracks and asks Spotify for at most 10', async () => {
    await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('hymn-clean', { name: 'Obscure Hymn' }), track('hymn-dirty', { name: 'Obscure Hymn (Explicit)', explicit: true }));
    sp.state.requests.length = 0;
    const res = await get('/api/review/search?songId=2&q=obscure');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ id: string }[]>().map((t) => t.id)).toEqual(['hymn-clean']);
    const searches = sp.state.requests.filter((r) => r.includes('/v1/search'));
    expect(searches.length).toBeGreaterThan(0);
    for (const r of searches) expect(Number(new URL(r.split(' ')[1]!).searchParams.get('limit'))).toBeLessThanOrEqual(10);
  });

  it('defaults the query from the stored song; 400 without either', async () => {
    await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('hymn-clean', { name: 'Obscure Hymn' }));
    const res = await get('/api/review/search?songId=2');
    expect(res.statusCode, res.body).toBe(200);
    expect((await get('/api/review/search?songId=unknown')).json().code).toBe('query_required');
    expect((await get('/api/review/search?songId=../x&q=a')).statusCode).toBe(400);
  });
});

describe('POST /api/review/choose', () => {
  it('stores the choice, re-syncs the affected playlists and clears the review', async () => {
    const m = await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('hymn-clean', { name: 'Obscure Hymn' }));
    const res = await post('/api/review/choose', { songId: '2', arrangementId: null, trackId: 'hymn-clean' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ trackId: string; syncs: { mappingId: string; result: string }[] }>();
    expect(body.trackId).toBe('hymn-clean');
    expect(body.syncs).toEqual([expect.objectContaining({ mappingId: m.id, result: 'updated' })]);
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1', 'spotify:track:hymn-clean']);
    expect((await get('/api/review')).json()).toEqual([]);
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
    expect(queryAudit(db, { action: 'match.chosen', limit: 5 }).items).toHaveLength(1);

    // A later full sync keeps the choice and doesn't re-flag it.
    expect((await post('/api/sync/all')).statusCode).toBe(200);
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1', 'spotify:track:hymn-clean']);
  });

  it('accepts open.spotify.com links', async () => {
    await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('hymnClean'));
    const res = await post('/api/review/choose', { songId: '2', trackId: 'https://open.spotify.com/track/hymnClean?si=x' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().trackId).toBe('hymnClean');
  });

  it('records the current PCO link so overriding a linked song is not later flagged as a link change', async () => {
    const m = await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('alt-1'));
    const res = await post('/api/review/choose', { songId: '1', arrangementId: null, trackId: 'alt-1' });
    expect(res.statusCode, res.body).toBe(200);
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris[0]).toBe('spotify:track:alt-1');
    await post('/api/sync/all');
    const reasons = (await get('/api/review')).json<{ songId: string; reason: string }[]>();
    expect(reasons.find((r) => r.songId === '1')).toBeUndefined();
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris[0]).toBe('spotify:track:alt-1');
  });

  it('uses the live PCO link, not a stale snapshot taken before the link was added', async () => {
    const m = await setlistWithUnmatchedSong(); // song 2 stored as no_match, snapshot has no link
    pco.state.attachments.song['2'] = [{ type: 'Attachment', id: 'att-2', attributes: { linked_url: 'https://open.spotify.com/track/linked2' } }];
    sp.state.catalog.push(track('linked2'), track('alt3'));
    await post('/api/sync/all'); // now resolves via the new PCO link; the snapshot is not refreshed
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
    expect((await post('/api/review/choose', { songId: '2', trackId: 'alt3' })).statusCode).toBe(200);
    await post('/api/sync/all');
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1', 'spotify:track:alt3']);
  });

  it('finds the current PCO link through a songbook window too', async () => {
    addPlan('p0', new Date('2026-12-06T15:00:00Z'), ['1']);
    const res0 = await post('/api/mappings', { type: 'songbook', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(res0.statusCode, res0.body).toBe(201);
    const pl = res0.json().mapping.spotifyPlaylistId as string;
    sp.state.catalog.push(track('alt2'));
    expect((await post('/api/review/choose', { songId: '1', trackId: 'alt2' })).statusCode).toBe(200);
    await post('/api/sync/all');
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
    expect(sp.state.playlists.get(pl)!.trackUris).toEqual(['spotify:track:alt2']);
  });

  it('400s an explicit track (nothing stored, nothing synced) and 404s an unknown one', async () => {
    const m = await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('dirty', { explicit: true }));
    const bad = await post('/api/review/choose', { songId: '2', arrangementId: null, trackId: 'dirty' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('explicit_track');
    const missing = await post('/api/review/choose', { songId: '2', arrangementId: null, trackId: 'nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('track_not_found');
    expect((await get('/api/review/count')).json()).toEqual({ count: 1 });
    expect(sp.state.playlists.get(m.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t1']);
    expect((await post('/api/review/choose', { songId: '2' })).statusCode).toBe(400);
  });

  it('a Spotify outage during the re-sync does not fail the choice; the mapping reports the error', async () => {
    const m = await setlistWithUnmatchedSong();
    sp.state.catalog.push(track('hymn-clean'));
    server.use(http.all(`${SPOTIFY_API_BASE}/v1/playlists/:id/items`, () => HttpResponse.json({}, { status: 503 })));
    const res = await post('/api/review/choose', { songId: '2', arrangementId: null, trackId: 'hymn-clean' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().syncs).toEqual([expect.objectContaining({ mappingId: m.id, result: 'error' })]);
    expect((await get('/api/review/count')).json()).toEqual({ count: 0 });
  });
});

describe('review lookup and skipped plans', () => {
  it('a songbook skip word keeps a skipped plan’s song out of the live lookup', async () => {
    addPlan('p0', new Date('2026-12-06T15:00:00Z'), ['1']);
    addPlan('p1', new Date('2026-12-07T15:00:00Z'), ['9']);
    pco.state.plans[ST]![1]!.attributes.title = 'Rehearsal night';
    const res0 = await post('/api/mappings', { type: 'songbook', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(res0.statusCode, res0.body).toBe(201);
    sp.state.catalog.push(track('alt9'));
    const itemRequests = () => pco.state.requests.filter((r) => r.includes('/plans/p1/items?include')).length;

    // The skip word is set after the last sync, so the song is still listed as in use by the playlist.
    pco.state.requests.length = 0;
    expect((await post('/api/review/choose', { songId: '9', trackId: 'alt9' })).statusCode).toBe(200);
    expect(itemRequests()).toBeGreaterThan(0); // not skipped yet: the plan is read

    const m = db.select().from(mappings).all()[0]!;
    db.update(mappings).set({ skipWordsJson: '["rehearsal"]' }).where(eq(mappings.id, m.id)).run();
    pco.state.requests.length = 0;
    expect((await post('/api/review/choose', { songId: '9', trackId: 'alt9' })).statusCode).toBe(200);
    expect(itemRequests()).toBe(0);
  });
});

describe('review lookup and deleted plans', () => {
  it('skips a plan Planning Center no longer has and keeps looking in the rest', async () => {
    addPlan('p1', new Date('2026-12-06T15:00:00Z'), ['2']);
    addPlan('p2', SUNDAY, ['1']);
    const res0 = await post('/api/mappings', { type: 'plan', serviceTypeId: ST, planIds: ['p1', 'p2'], playlist: { create: {} }, confirmReplace: false });
    expect(res0.statusCode, res0.body).toBe(201);
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p1');
    server.use(http.get(/\/plans\/p1\/items/, () => HttpResponse.json({}, { status: 404 }))); // deleted
    sp.state.catalog.push(track('alt1'));
    expect((await post('/api/review/choose', { songId: '1', trackId: 'alt1' })).statusCode).toBe(200);
    const stored = db.select().from(songMatches).where(eq(songMatches.pcoSongId, '1')).get();
    expect(stored?.pcoLinkAtChoice).toBe('t1'); // read live from p2, not lost to p1's 404
  });
});
