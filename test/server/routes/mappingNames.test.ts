import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { mappings } from '../../../src/server/db/schema.js';
import { PLAYLIST_DESCRIPTION } from '../../../src/server/spotify/client.js';
import type { Db } from '../../../src/server/db/client.js';
import type { JsonApiResource } from '../../../src/server/pco/http.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';
import { SPOTIFY_API_BASE } from '../../mocks/spotify.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';

const { pco, sp, server } = useMockServers();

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

  it('refuses {plan-title} on a Plans playlist with several plans, on create and on PATCH, until it is back to one', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2'], 'Later');
    const bad = await create('plan', '{plan-title}', { planIds: ['p1', 'p2'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'name_placeholder_not_allowed' });

    const ok = await create('plan', '{plan-title}', { planId: 'p1' });
    expect(ok.statusCode, ok.body).toBe(201);
    const id = ok.json().mapping.id as string;
    const two = await patch(`/api/mappings/${id}`, { planIds: ['p1', 'p2'] });
    expect(two.statusCode).toBe(400);
    expect(two.json()).toMatchObject({ code: 'name_placeholder_not_allowed' });
    const one = await patch(`/api/mappings/${id}`, { planIds: ['p2'] });
    expect(one.statusCode, one.body).toBe(200);
  });

  it('a Plans playlist with several plans renders {plan-date} as a range', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2'], 'Later');
    const res = await create('plan', 'Retreat – {plan-date}', { planIds: ['p2', 'p1'] });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mapping.name).toBe('Retreat – Dec 13 – 20');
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

describe('changing what a playlist follows', () => {
  const ST2 = '200';
  function addPlanTo(st: string, id: string, start: Date, songIds: string[], title: string | null) {
    const before = pco.state.plans[ST];
    addPlan(id, start, songIds, title);
    if (st !== ST) {
      const p = pco.state.plans[ST]!.pop()!;
      (pco.state.plans[st] ??= []).push(p);
      if (before === undefined && pco.state.plans[ST]!.length === 0) delete pco.state.plans[ST];
    }
  }
  beforeEach(() => {
    pco.state.serviceTypes.push({ type: 'ServiceType', id: ST2, attributes: { name: 'Youth' } });
  });

  it('a setlist moves to another service type: same Spotify playlist, pin cleared, re-synced, name refilled', async () => {
    addPlanTo(ST, 'p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlanTo(ST, 'p1b', new Date('2026-12-20T15:00:00Z'), ['1'], 'Later');
    addPlanTo(ST2, 'y1', new Date('2026-12-11T01:00:00Z'), ['5'], 'Youth Night');
    const { mapping } = (await create('setlist', '{plan-title} – Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    expect((await post(`/api/mappings/${mapping.id}/pin`, { planId: 'p1b' })).statusCode).toBe(200);

    const res = await patch(`/api/mappings/${mapping.id}`, { serviceTypeId: ST2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().sync).toMatchObject({ result: 'updated' });
    expect(row(mapping.id)).toMatchObject({
      serviceTypeId: ST2,
      pinnedPlanId: null,
      currentPlanId: 'y1',
      spotifyPlaylistId: mapping.spotifyPlaylistId,
      name: 'Youth Night – Setlist',
      state: 'ok',
    });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)).toMatchObject({ name: 'Youth Night – Setlist', trackUris: ['spotify:track:t5'] });
    const audit = queryAudit(db, { targetId: mapping.id, limit: 100 }).items.find((e) => e.action === 'mapping.updated' && (e.after as { serviceTypeId?: string }).serviceTypeId);
    expect(audit).toMatchObject({ before: { serviceTypeId: ST, pinnedPlanId: 'p1b' }, after: { serviceTypeId: ST2, pinnedPlanId: null } });
  });

  it('a plan playlist can follow another plan; a new service type needs a plan from it', async () => {
    addPlanTo(ST, 'p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlanTo(ST, 'p2', new Date('2026-12-24T23:00:00Z'), ['2'], 'Christmas Eve');
    addPlanTo(ST2, 'y1', new Date('2026-12-11T01:00:00Z'), ['5'], 'Youth Night');
    const { mapping } = (await create('plan', 'Special', { planId: 'p1' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();

    const next = await patch(`/api/mappings/${mapping.id}`, { planId: 'p2' });
    expect(next.statusCode, next.body).toBe(200);
    expect(row(mapping.id)).toMatchObject({ planId: 'p2', currentPlanId: 'p2', name: 'Special' });
    expect(sp.state.playlists.get(mapping.spotifyPlaylistId)!.trackUris).toEqual(['spotify:track:t2']);

    const noPlan = await patch(`/api/mappings/${mapping.id}`, { serviceTypeId: ST2 });
    expect(noPlan.statusCode).toBe(400);
    expect(noPlan.json()).toMatchObject({ code: 'plan_required' });
    const both = await patch(`/api/mappings/${mapping.id}`, { serviceTypeId: ST2, planId: 'y1' });
    expect(both.statusCode, both.body).toBe(200);
    expect(row(mapping.id)).toMatchObject({ serviceTypeId: ST2, planId: 'y1' });
  });

  it('refuses a plan on a setlist, an unknown service type or plan, and changes nothing', async () => {
    addPlanTo(ST, 'p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist')).json<{ mapping: { id: string } }>();
    const before = row(mapping.id);
    expect((await patch(`/api/mappings/${mapping.id}`, { planId: 'p1' })).json()).toMatchObject({ code: 'plan_only_for_plan' });
    expect((await patch(`/api/mappings/${mapping.id}`, { serviceTypeId: '999' })).json()).toMatchObject({ code: 'unknown_service_type' });
    const plan = (await create('plan', 'One', { planId: 'p1' })).json<{ mapping: { id: string } }>().mapping;
    expect((await patch(`/api/mappings/${plan.id}`, { planId: '424242' })).json()).toMatchObject({ code: 'unknown_plan' });
    expect(row(mapping.id)).toEqual(before);
  });
});

describe('playlist descriptions', () => {
  const puts = (playlistId: string) => renames(playlistId);
  const desc = (playlistId: string) => sp.state.playlists.get(playlistId)!.description;

  it('creates with a rendered description, stores the template and what was written, and returns the template', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const res = await create('setlist', 'Events – Setlist', { description: 'Songs for {plan-title} on {plan-date}' });
    expect(res.statusCode, res.body).toBe(201);
    const { mapping } = res.json<{ mapping: { id: string; spotifyPlaylistId: string; description: string | null } }>();
    expect(mapping.description).toBe('Songs for {plan-title} on {plan-date}');
    expect(desc(mapping.spotifyPlaylistId)).toBe('Songs for Night of Prayer on Dec 13');
    expect(row(mapping.id)).toMatchObject({ descriptionTemplate: 'Songs for {plan-title} on {plan-date}', descriptionLastSet: 'Songs for Night of Prayer on Dec 13' });
    // The first sync agrees, so Spotify is not written to again.
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(0);
  });

  it('a mapping without a template still gets the default line and returns description null', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string; description: string | null } }>();
    expect(mapping.description).toBeNull();
    expect(desc(mapping.spotifyPlaylistId)).toBe(PLAYLIST_DESCRIPTION);
    expect(row(mapping.id)).toMatchObject({ descriptionTemplate: null, descriptionLastSet: null });
  });

  it('refuses a bad description on create (nothing created)', async () => {
    const long = await create('setlist', 'Events', { description: 'x'.repeat(301) });
    expect(long.statusCode).toBe(400);
    const songbook = await create('songbook', 'Events', { description: 'For {plan-title}' });
    expect(songbook.statusCode).toBe(400);
    expect(songbook.json()).toMatchObject({ code: 'description_placeholder_not_allowed' });
    expect(sp.state.playlists.size).toBe(0);
  });

  it('linking an existing playlist with a description writes it', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    sp.state.playlists.set('ex1', { ownerId: sp.state.me.id, name: 'Mine', public: false, trackUris: [], snapshotId: 's', description: 'old' });
    const res = await post('/api/mappings', {
      type: 'setlist', serviceTypeId: ST, playlist: { existingId: 'ex1' }, confirmReplace: false, description: 'For {plan-title}',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(desc('ex1')).toBe('For Night of Prayer');
    expect(row(res.json().mapping.id).descriptionLastSet).toBe('For Night of Prayer');
  });

  it('PATCH with a changed template writes once; the same template again writes nothing; null resets and leaves Spotify alone', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist')).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    const before = puts(mapping.spotifyPlaylistId).length;

    const set = await patch(`/api/mappings/${mapping.id}`, { description: 'Next up: {plan-title}' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().mapping.description).toBe('Next up: {plan-title}');
    expect(desc(mapping.spotifyPlaylistId)).toBe('Next up: Night of Prayer');
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(before + 1);
    expect(row(mapping.id)).toMatchObject({ descriptionTemplate: 'Next up: {plan-title}', descriptionLastSet: 'Next up: Night of Prayer' });

    await patch(`/api/mappings/${mapping.id}`, { description: 'Next up: {plan-title}' });
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(before + 1);

    const reset = await patch(`/api/mappings/${mapping.id}`, { description: null });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(reset.json().mapping.description).toBeNull();
    expect(row(mapping.id)).toMatchObject({ descriptionTemplate: null, descriptionLastSet: null });
    expect(desc(mapping.spotifyPlaylistId)).toBe('Next up: Night of Prayer');
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(before + 1);

    const blank = await patch(`/api/mappings/${mapping.id}`, { description: '   ' });
    expect(blank.statusCode).toBe(200);
    expect(blank.json().mapping.description).toBeNull();
  });

  it('PATCH refuses a bad description', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const songbook = (await create('songbook', 'Events – Songbook')).json<{ mapping: { id: string } }>().mapping;
    const bad = await patch(`/api/mappings/${songbook.id}`, { description: '{plan-date} songs' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'description_placeholder_not_allowed' });
    const long = await patch(`/api/mappings/${songbook.id}`, { description: 'x'.repeat(301) });
    expect(long.statusCode).toBe(400);
    expect(long.json()).toMatchObject({ code: 'description_too_long' });
  });

  it('a songbook description is plain text, written as is', async () => {
    const { mapping } = (await create('songbook', 'Events – Songbook', { description: 'Every song we play' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    expect(desc(mapping.spotifyPlaylistId)).toBe('Every song we play');
  });

  it('a songbook description with a URL and punctuation is written unchanged, once, and not again on the next sync', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const text = 'More at https://example.org/worship -- enjoy!';
    const { mapping } = (await create('songbook', 'Events – Songbook', { description: text })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    expect(desc(mapping.spotifyPlaylistId)).toBe(text);
    expect(row(mapping.id).descriptionLastSet).toBe(text);
    await post('/api/sync/all');
    await post('/api/sync/all');
    expect(desc(mapping.spotifyPlaylistId)).toBe(text);
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(0);
  });

  it('swapping to an existing Spotify playlist writes the description there and stores it', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist', { description: 'For {plan-title}' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    sp.state.playlists.set('ex2', { ownerId: sp.state.me.id, name: 'Other', public: false, trackUris: [], snapshotId: 's', description: 'old' });
    const res = await patch(`/api/mappings/${mapping.id}`, { playlist: { existingId: 'ex2' }, confirmReplace: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(row(mapping.id).spotifyPlaylistId).toBe('ex2');
    expect(desc('ex2')).toBe('For Night of Prayer');
    expect(row(mapping.id).descriptionLastSet).toBe('For Night of Prayer');
  });

  it('swapping to a newly created Spotify playlist writes the description there and stores it', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    const { mapping } = (await create('setlist', 'Events – Setlist', { description: 'For {plan-title}' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    const res = await patch(`/api/mappings/${mapping.id}`, { playlist: { create: { name: 'Fresh' } }, confirmReplace: true });
    expect(res.statusCode, res.body).toBe(200);
    const now = row(mapping.id);
    expect(now.spotifyPlaylistId).not.toBe(mapping.spotifyPlaylistId);
    expect(desc(now.spotifyPlaylistId)).toBe('For Night of Prayer');
    expect(now.descriptionLastSet).toBe('For Night of Prayer');
  });

  it('sync rewrites the description when the plan moves, once per change, and audits it', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2'], 'Christmas');
    const { mapping } = (await create('setlist', 'Events – Setlist', { description: 'For {plan-title}' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    await post('/api/sync/all');
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(0);

    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p1');
    await post('/api/sync/all');
    expect(desc(mapping.spotifyPlaylistId)).toBe('For Christmas');
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(1);
    expect(row(mapping.id).descriptionLastSet).toBe('For Christmas');
    await post('/api/sync/all');
    expect(puts(mapping.spotifyPlaylistId)).toHaveLength(1);
    expect(queryAudit(db, { targetId: mapping.id, limit: 100 }).items.find((e) => e.action === 'playlist.description_set')).toMatchObject({
      before: { description: 'For Night of Prayer' },
      after: { description: 'For Christmas' },
    });
  });

  it('a Spotify error on the description does not fail the sync', async () => {
    addPlan('p1', new Date('2026-12-13T15:00:00Z'), ['1'], 'Night of Prayer');
    addPlan('p2', new Date('2026-12-20T15:00:00Z'), ['2'], 'Christmas');
    const { mapping } = (await create('setlist', 'Events – Setlist', { description: 'For {plan-title}' })).json<{ mapping: { id: string; spotifyPlaylistId: string } }>();
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p1');
    const orig = sp.state.playlists.get(mapping.spotifyPlaylistId)!;
    // Spotify refuses the PUT that sets details only; items still work.
    server.use(http.put(`${SPOTIFY_API_BASE}/v1/playlists/:id`, () => HttpResponse.json({ error: 'nope' }, { status: 400 })));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await post('/api/sync/all');
    warn.mockRestore();
    expect(res.json()).toMatchObject({ status: 'ok' });
    expect(row(mapping.id)).toMatchObject({ state: 'ok', descriptionLastSet: 'For Night of Prayer' });
    expect(orig.trackUris).toEqual(['spotify:track:t2']);
  });
});
