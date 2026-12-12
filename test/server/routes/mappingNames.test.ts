import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { mappings } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import type { JsonApiResource } from '../../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';
import { SPOTIFY_API_BASE } from '../../mocks/spotify.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';

const { pco, sp } = useMockServers();

const ST = '100';
const HOUR = 3_600_000;
const NOW = new Date('2026-12-09T12:00:00Z'); // Wednesday; the org is in America/Chicago

let app: FastifyInstance;
let db: Db;
let cookie: string;

const track = (id: string): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: `Song ${id}`, artists: ['Band'], album: 'Album', albumArtUrl: null, durationMs: 1, explicit: false,
});

function addPlan(id: string, start: Date, songIds: string[], title: string | null) {
  (pco.state.plans[ST] ??= []).push({ type: 'Plan', id, attributes: { title, sort_date: start.toISOString() } });
  pco.state.planTimes[id] = [
    { type: 'PlanTime', id: `pt-${id}`, attributes: { time_type: 'service', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 1.5 * HOUR).toISOString() } },
  ];
  pco.state.items[id] = songIds.map((sid, i): JsonApiResource => {
    if (!pco.state.songs.some((s) => s.id === sid)) {
      pco.state.songs.push({ type: 'Song', id: sid, attributes: { title: `Song ${sid}`, author: null, ccli_number: null } });
      pco.state.attachments.song[sid] = [{ type: 'Attachment', id: `att-${sid}`, attributes: { linked_url: `https://open.spotify.com/track/t${sid}` } }];
      sp.state.catalog.push(track(`t${sid}`));
    }
    return {
      type: 'Item', id: `${id}-i${i}`, attributes: { sequence: i + 1, title: `Song ${sid}`, item_type: 'song' },
      relationships: { song: { data: { type: 'Song', id: sid } }, arrangement: { data: null } },
    };
  });
}

const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers: { cookie }, payload });
const patch = (url: string, payload: object) => app.inject({ method: 'PATCH', url, headers: { cookie }, payload });
const row = (id: string) => db.select().from(mappings).where(eq(mappings.id, id)).get()!;
const renames = (playlistId: string) => sp.state.requests.filter((r) => r === `PUT ${SPOTIFY_API_BASE}/v1/playlists/${playlistId}`);

async function create(type: 'setlist' | 'songbook' | 'plan', name: string, extra: object = {}) {
  return post('/api/mappings', { type, serviceTypeId: ST, playlist: { create: { name } }, confirmReplace: false, ...extra });
}

beforeEach(async () => {
  pco.clearPco();
  pco.state.serviceTypes = [{ type: 'ServiceType', id: ST, attributes: { name: 'Events' } }];
  ({ app, db } = await buildRouteTestApp({ now: NOW }));
  cookie = await setupOwner(app);
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

describe('playlist names with placeholders', () => {
  it('a setlist is created with the next plan’s title and date filled in, and keeps the template', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Member’s Event/Night of Prayer');
    const res = await create('setlist', '{plan-title} – Event Setlist ({plan-date})');
    expect(res.statusCode, res.body).toBe(201);
    const { mapping } = res.json<{ mapping: { id: string; name: string; nameTemplate: string; spotifyPlaylistId: string } }>();
    expect(mapping.name).toBe('Member’s Event/Night of Prayer – Event Setlist (Dec 13)');
    expect(mapping.nameTemplate).toBe('{plan-title} – Event Setlist ({plan-date})');
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.name).toBe(mapping.name);
    // The first sync agrees with the name it was created with, so Spotify is not asked to rename it.
    expect(renames(mapping.spotifyPlaylistId)).toHaveLength(0);
  });

  it('renames the playlist when the setlist moves to the next plan, and only then', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Member’s Event/Night of Prayer');
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2'], null);
    const { mapping } = (await create('setlist', '{plan-title} – Event Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();

    expect((await post('/api/sync/all')).json()).toMatchObject({ status: 'ok' });
    expect(renames(mapping.spotifyPlaylistId)).toHaveLength(0);

    // p1 is removed from Planning Center: the setlist moves on to p2, which has no title, so its date is used.
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p1');
    await post('/api/sync/all');
    expect(row(mapping.id)).toMatchObject({ name: 'Dec 20 – Event Setlist', currentPlanId: 'p2' });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)).toMatchObject({ name: 'Dec 20 – Event Setlist', trackUris: ['spotify:track:t2'] });
    expect(renames(mapping.spotifyPlaylistId)).toHaveLength(1);
    expect(queryAudit(db, { targetId: mapping.id, limit: 100 }).items.find((e) => e.action === 'playlist.renamed')).toMatchObject({
      before: { name: 'Member’s Event/Night of Prayer – Event Setlist' },
      after: { name: 'Dec 20 – Event Setlist', planId: 'p2' },
    });

    // A retitle in Planning Center is picked up too.
    pco.state.plans[ST]![0]!.attributes.title = 'Christmas';
    await post('/api/sync/all');
    expect(row(mapping.id).name).toBe('Christmas – Event Setlist');
    expect(renames(mapping.spotifyPlaylistId)).toHaveLength(2);
  });

  it('a plan playlist is filled from its plan', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const res = await create('plan', '{plan-date} {plan-title}', { planId: 'p1' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mapping).toMatchObject({ name: 'Dec 13 Night of Prayer', nameTemplate: '{plan-date} {plan-title}' });
  });

  it('refuses placeholders on a songbook and unknown placeholders anywhere, creating nothing', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const songbook = await create('songbook', '{plan-title} – Songbook');
    expect(songbook.statusCode).toBe(400);
    expect(songbook.json()).toMatchObject({ code: 'name_placeholder_not_allowed' });
    const typo = await create('setlist', '{plan-name} – Setlist');
    expect(typo.statusCode).toBe(400);
    expect(typo.json()).toMatchObject({ code: 'name_placeholder_unknown', error: '{plan-name} isn’t a placeholder. Use {plan-title} or {plan-date}.' });
    expect(db.select().from(mappings).all()).toEqual([]);
    expect(sp.state.playlists.size).toBe(0);
  });

  it('editing the name sets or clears the template and renames on Spotify right away', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    expect(row(mapping.id).nameTemplate).toBeNull();

    const set = await patch(`/api/mappings/${mapping.id}`, { name: '{plan-title} – Setlist' });
    expect(set.statusCode, set.body).toBe(200);
    expect(row(mapping.id)).toMatchObject({ name: 'Night of Prayer – Setlist', nameTemplate: '{plan-title} – Setlist' });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.name).toBe('Night of Prayer – Setlist');

    const clear = await patch(`/api/mappings/${mapping.id}`, { name: 'Events' });
    expect(clear.statusCode, clear.body).toBe(200);
    expect(row(mapping.id)).toMatchObject({ name: 'Events', nameTemplate: null });

    const songbook = (await create('songbook', 'Events – Songbook')).json<{ mapping: { id: string } }>().mapping;
    const bad = await patch(`/api/mappings/${songbook.id}`, { name: '{plan-date} songs' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'name_placeholder_not_allowed' });
    expect(row(songbook.id).name).toBe('Events – Songbook');
  });

  it('leaves the name alone while the setlist waits for songs', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', '{plan-title} – Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    pco.state.plans[ST] = [];
    addPlan('p3', new Date('2026-12-13T15:00:00Z'), [], 'Empty plan');
    await post('/api/sync/all');
    expect(row(mapping.id)).toMatchObject({ name: 'Night of Prayer – Setlist', state: 'needs_attention' });
    expect(renames(mapping.spotifyPlaylistId)).toHaveLength(0);
  });
});
