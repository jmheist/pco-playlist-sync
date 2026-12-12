import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { PCO_MOCK_BASE } from '../../mocks/pco.js';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queryAudit } from '../../../src/server/audit/audit.js';
import type { Db } from '../../../src/server/db/client.js';
import { mappings, mappingSkip, syncRunItems } from '../../../src/server/db/schema.js';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';
import { planBuilders, ST } from '../../helpers/plans.js';

const { pco, sp, server } = useMockServers();
const { addPlan, seedServiceType } = planBuilders(pco, sp);

const NOW = new Date('2026-12-09T12:00:00Z');
const D1 = new Date('2026-12-13T15:00:00Z');
const D2 = new Date('2026-12-20T15:00:00Z');
const D3 = new Date('2026-12-27T15:00:00Z');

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

const send = (method: 'POST' | 'PATCH' | 'DELETE' | 'GET', url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const row = (id: string) => db.select().from(mappings).where(eq(mappings.id, id)).get()!;
const skips = (id: string) => db.select().from(mappingSkip).where(eq(mappingSkip.mappingId, id)).all().map((r) => r.planId);
const runItems = (id: string) => db.select().from(syncRunItems).where(eq(syncRunItems.mappingId, id)).all().length;
const uris = (playlistId: string) => sp.state.playlists.get(playlistId)!.trackUris;

async function create(type: 'setlist' | 'songbook' | 'plan', extra: object = {}) {
  return send('POST', '/api/mappings', { type, serviceTypeId: ST, playlist: { create: { name: `${type} list` } }, confirmReplace: false, ...extra });
}
async function make(type: 'setlist' | 'songbook' | 'plan', extra: object = {}) {
  const res = await create(type, extra);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ mapping: { id: string; spotifyPlaylistId: string } }>().mapping;
}

describe('Plans playlists', () => {
  it('stores the chosen order and the earliest plan as planId', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    const m = await make('plan', { planIds: ['p2', 'p1', 'p2'] });
    expect(row(m.id)).toMatchObject({ planId: 'p1', planIdsJson: '["p2","p1"]' });
    expect(uris(m.spotifyPlaylistId).sort()).toEqual(['spotify:track:t1', 'spotify:track:t2']);
  });

  it('planId alone still means one plan; neither is refused; unknown plans are refused', async () => {
    addPlan('p1', D1, ['1']);
    const m = await make('plan', { planId: 'p1' });
    expect(row(m.id)).toMatchObject({ planId: 'p1' });
    expect((await create('plan')).statusCode).toBe(400);
    const unknown = await create('plan', { planIds: ['p1', 'nope'] });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_plan');
  });

  it('refuses 21 plans, and planIds on other kinds', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `p${i}`);
    expect((await create('plan', { planIds: ids })).statusCode).toBe(400);
    expect((await create('setlist', { planIds: ['p1'] })).statusCode).toBe(400);
    expect((await create('songbook', { planId: 'p1' })).statusCode).toBe(400);
  });

  it('refuses skipWords on a Plans playlist and stores normalized ones on others', async () => {
    addPlan('p1', D1, ['1']);
    const m = await make('plan', { planIds: ['p1'] });
    const bad = await send('PATCH', `/api/mappings/${m.id}`, { skipWords: ['Rehearsal'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('skip_not_for_plans');

    const s = await make('setlist');
    const ok = await send('PATCH', `/api/mappings/${s.id}`, { skipWords: [' Rehearsal ', 'rehearsal', ''] });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(row(s.id).skipWordsJson).toBe('["Rehearsal"]');
    expect(ok.json().mapping.skipWords).toEqual(['Rehearsal']);
    await send('PATCH', `/api/mappings/${s.id}`, { skipWords: [] });
    expect(row(s.id).skipWordsJson).toBeNull();
    const tooLong = await send('PATCH', `/api/mappings/${s.id}`, { skipWords: ['x'.repeat(51)] });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().code).toBe('skip_words_invalid');
  });

  it('accepts 21 skip words that dedupe to 20 and refuses 21 distinct ones', async () => {
    addPlan('p1', D1, ['1']);
    const s = await make('setlist');
    const words = Array.from({ length: 20 }, (_, i) => `word${i}`);
    const ok = await send('PATCH', `/api/mappings/${s.id}`, { skipWords: [...words, 'WORD0'] });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().mapping.skipWords).toHaveLength(20);
    const bad = await send('PATCH', `/api/mappings/${s.id}`, { skipWords: [...words, 'extra'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('skip_words_invalid');
  });

  it('patching planIds re-syncs and resets the pin state; planId in a patch means [planId]', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    addPlan('p3', D3, ['3']);
    const m = await make('plan', { planIds: ['p1'] });
    const res = await send('PATCH', `/api/mappings/${m.id}`, { planIds: ['p3', 'p2'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(row(m.id)).toMatchObject({ planId: 'p2', planIdsJson: '["p3","p2"]' });
    expect(res.json().sync).not.toBeNull();
    expect(uris(m.spotifyPlaylistId).sort()).toEqual(['spotify:track:t2', 'spotify:track:t3']);
    await send('PATCH', `/api/mappings/${m.id}`, { planId: 'p1' });
    expect(row(m.id)).toMatchObject({ planId: 'p1', planIdsJson: '["p1"]' });
    const bad = await send('PATCH', `/api/mappings/${m.id}`, { planIds: ['p1', 'nope'] });
    expect(bad.json().code).toBe('unknown_plan');
  });

  it('the view lists plans, the missing count and the first plan for older clients', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    const m = await make('plan', { planIds: ['p2', 'p1'] });
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p2');
    const v = (await send('GET', `/api/mappings/${m.id}`)).json();
    expect(v).toMatchObject({
      planIds: ['p2', 'p1'],
      plans: [{ id: 'p1', title: 'Plan p1', date: '2026-12-13' }],
      missingPlanCount: 1,
      skipWords: [],
      skippedPlanIds: [],
      planId: 'p1',
      planTitle: 'Plan p1',
    });
  });
});

describe('missingPlanCount', () => {
  it('counts a deleted plan (404) but not one whose lookup failed (5xx)', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    addPlan('p3', D3, ['3']);
    const m = await make('plan', { planIds: ['p1', 'p2', 'p3'] });
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p2'); // deleted: 404
    server.use(http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans/p3`, () => HttpResponse.json({}, { status: 503 })));
    const v = (await send('GET', `/api/mappings/${m.id}`)).json();
    expect(v.plans.map((p: { id: string }) => p.id)).toEqual(['p1']);
    expect(v.missingPlanCount).toBe(1);
    expect(v.missingPlanIds).toEqual(['p2']);
  });

  it('lists no missingPlanIds when every lookup failed (5xx)', async () => {
    addPlan('p1', D1, ['1']);
    const m = await make('plan', { planIds: ['p1'] });
    server.use(http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:stId/plans/p1`, () => HttpResponse.json({}, { status: 503 })));
    const v = (await send('GET', `/api/mappings/${m.id}`)).json();
    expect(v.planIds).toEqual(['p1']);
    expect(v.plans).toEqual([]);
    expect(v.missingPlanIds).toEqual([]);
    expect(v.missingPlanCount).toBe(0);
  });
});

describe('skip routes', () => {
  it('skips and un-skips a plan, auditing and re-syncing each time', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    const m = await make('setlist');
    expect(uris(m.spotifyPlaylistId)).toEqual(['spotify:track:t1']);
    const before = runItems(m.id);

    const res = await send('POST', `/api/mappings/${m.id}/skip`, { planId: 'p1' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().sync).not.toBeNull();
    expect(res.json().mapping.skippedPlanIds).toEqual(['p1']);
    expect(skips(m.id)).toEqual(['p1']);
    expect(uris(m.spotifyPlaylistId)).toEqual(['spotify:track:t2']);
    expect(runItems(m.id)).toBeGreaterThan(before);
    expect(queryAudit(db, { action: 'plan.skipped', limit: 10 }).items).toHaveLength(1);

    const un = await send('DELETE', `/api/mappings/${m.id}/skip/p1`);
    expect(un.statusCode, un.body).toBe(200);
    expect(un.json().mapping.skippedPlanIds).toEqual([]);
    expect(skips(m.id)).toEqual([]);
    expect(uris(m.spotifyPlaylistId)).toEqual(['spotify:track:t1']);
    expect(queryAudit(db, { action: 'plan.unskipped', limit: 10 }).items).toHaveLength(1);
  });

  it('works for songbooks and refuses Plans playlists', async () => {
    addPlan('p0', new Date('2026-12-06T15:00:00Z'), ['1']);
    const sb = await make('songbook');
    expect((await send('POST', `/api/mappings/${sb.id}/skip`, { planId: 'p0' })).statusCode).toBe(200);
    expect(uris(sb.spotifyPlaylistId)).toEqual([]);
    addPlan('p1', D1, ['1']);
    const p = await make('plan', { planIds: ['p1'] });
    const bad = await send('POST', `/api/mappings/${p.id}/skip`, { planId: 'p1' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('skip_not_for_plans');
    expect((await send('DELETE', `/api/mappings/${p.id}/skip/p1`)).statusCode).toBe(400);
  });

  it('skipping the pinned plan clears the pin; pinning a skipped plan removes the skip', async () => {
    addPlan('p1', D1, ['1']);
    addPlan('p2', D2, ['2']);
    const m = await make('setlist');
    expect((await send('POST', `/api/mappings/${m.id}/pin`, { planId: 'p2' })).statusCode).toBe(200);
    expect(row(m.id).pinnedPlanId).toBe('p2');
    const res = await send('POST', `/api/mappings/${m.id}/skip`, { planId: 'p2' });
    expect(res.statusCode, res.body).toBe(200);
    expect(row(m.id).pinnedPlanId).toBeNull();
    expect(skips(m.id)).toEqual(['p2']);
    expect(uris(m.spotifyPlaylistId)).toEqual(['spotify:track:t1']);

    expect((await send('POST', `/api/mappings/${m.id}/pin`, { planId: 'p2' })).statusCode).toBe(200);
    expect(skips(m.id)).toEqual([]);
    expect(row(m.id).pinnedPlanId).toBe('p2');
  });
});
