import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../../src/server/db/client.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';
import { planBuilders, ST, track } from '../../helpers/plans.js';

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
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
const post = (url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });

async function createSetlist() {
  const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ mapping: { id: string; trackCount: number | null } }>().mapping;
}

describe('mapping track count', () => {
  it('includes the track count from the last successful sync', async () => {
    addPlan('p1', SUNDAY, ['1', '3']);
    const m = await createSetlist();
    expect(m.trackCount).toBe(2);
    expect((await get('/api/mappings')).json<{ trackCount: number | null }[]>()[0]!.trackCount).toBe(2);
  });
});

type Song = {
  songId: string;
  arrangementId: string | null;
  title: string | null;
  trackId: string | null;
  source: string | null;
  reviewReason: string | null;
  track: { id: string; name: string } | null;
};
const songsOf = async (id: string) => (await get(`/api/mappings/${id}/songs`)).json<{ songs: Song[] }>().songs;

describe('GET /api/mappings/:id/songs', () => {
  it('lists the songs of the latest sync in plan order with what the sync resolved', async () => {
    addPlan('p1', SUNDAY, ['1', { id: '2', link: null, title: 'Obscure Hymn' }, '1']);
    const m = await createSetlist();
    const res = await get(`/api/mappings/${m.id}/songs`);
    expect(res.statusCode, res.body).toBe(200);
    const { songs } = res.json<{ songs: Song[] }>();
    // The reprise of song 1 is listed once.
    expect(songs.map((s) => s.songId)).toEqual(['1', '2']);
    expect(songs[0]).toMatchObject({
      songId: '1',
      arrangementId: null,
      title: 'Song 1',
      trackId: 't1',
      source: 'pco_link',
      reviewReason: null,
      track: { id: 't1', name: 'Song t1', artists: ['Band'] },
    });
    expect(songs[1]).toMatchObject({ songId: '2', title: 'Obscure Hymn', trackId: null, source: 'auto', reviewReason: 'no_match', track: null });
  });

  it('shows a manual choice with its track', async () => {
    addPlan('p1', SUNDAY, ['1']);
    const m = await createSetlist();
    sp.state.catalog.push(track('alt1', { name: 'Alt take' }));
    expect((await post('/api/review/choose', { songId: '1', arrangementId: null, trackId: 'alt1' })).statusCode).toBe(200);
    expect((await songsOf(m.id))[0]).toMatchObject({ trackId: 'alt1', source: 'manual', reviewReason: null, track: { name: 'Alt take' } });
  });

  it('shows the new PCO link track when the link changed after a manual choice', async () => {
    addPlan('p1', SUNDAY, ['1']);
    const m = await createSetlist();
    sp.state.catalog.push(track('alt1'), track('newlink', { name: 'New link' }));
    await post('/api/review/choose', { songId: '1', arrangementId: null, trackId: 'alt1' });
    pco.state.attachments.song['1'] = [{ type: 'Attachment', id: 'att-1', attributes: { linked_url: 'https://open.spotify.com/track/newlink' } }];
    await post('/api/sync/all');
    expect((await songsOf(m.id))[0]).toMatchObject({
      trackId: 'newlink',
      source: 'pco_link',
      reviewReason: 'pco_link_changed',
      track: { id: 'newlink', name: 'New link' },
    });
  });

  it('shows the clean fallback when a manual choice turns explicit, or nothing when there is none', async () => {
    addPlan('p1', SUNDAY, ['1', { id: '2', link: null, title: 'Obscure Hymn' }]);
    const m = await createSetlist();
    sp.state.catalog.push(track('alt1'), track('hymn-clean', { name: 'Obscure Hymn' }));
    await post('/api/review/choose', { songId: '1', arrangementId: null, trackId: 'alt1' });
    await post('/api/review/choose', { songId: '2', arrangementId: null, trackId: 'hymn-clean' });
    for (const id of ['alt1', 'hymn-clean']) sp.state.catalog.find((t) => t.id === id)!.explicit = true;
    // Syncs reuse what is known; the overnight check is what notices a track turning explicit. Record what it would.
    const stored = JSON.parse((db.$client.prepare("SELECT value_json AS v FROM settings WHERE key = 'trackCache'").get() as { v: string }).v) as Record<
      string,
      { track: { explicit: boolean } }
    >;
    for (const id of ['alt1', 'hymn-clean']) stored[id]!.track.explicit = true;
    db.$client.prepare("UPDATE settings SET value_json = ? WHERE key = 'trackCache'").run(JSON.stringify(stored));
    await post('/api/sync/all');
    const songs = await songsOf(m.id);
    // Song 1 falls back to its clean PCO link; song 2 has no clean option and is left off.
    expect(songs[0]).toMatchObject({ trackId: 't1', source: 'pco_link', reviewReason: 'explicit', track: { id: 't1' } });
    expect(songs[1]).toMatchObject({ trackId: null, track: null, reviewReason: 'explicit' });
  });

  it('never shows an explicit PCO-linked track', async () => {
    sp.state.catalog.push(track('dirty5', { explicit: true }));
    addPlan('p1', SUNDAY, ['1', { id: '5', link: 'dirty5' }]);
    const m = await createSetlist();
    const song5 = (await songsOf(m.id)).find((s) => s.songId === '5')!;
    expect(song5.trackId).not.toBe('dirty5');
    expect(song5.track?.id ?? null).not.toBe('dirty5');
  });

  it('reads only the database: no Planning Center or Spotify requests', async () => {
    addPlan('p1', SUNDAY, ['1', { id: '2', link: null, title: 'Obscure Hymn' }]);
    const m = await createSetlist();
    pco.state.requests.length = 0;
    sp.state.requests.length = 0;
    expect((await songsOf(m.id)).length).toBe(2);
    expect(pco.state.requests).toEqual([]);
    expect(sp.state.requests).toEqual([]);
  });

  it('is empty before the first sync with songs; 404 for an unknown mapping; needs a session', async () => {
    const m = await createSetlist(); // no plans: nothing synced
    expect((await get(`/api/mappings/${m.id}/songs`)).json()).toEqual({ songs: [] });
    expect((await get('/api/mappings/nope/songs')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/mappings/${m.id}/songs` })).statusCode).toBe(401);
  });
});
