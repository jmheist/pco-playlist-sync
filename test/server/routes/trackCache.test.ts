import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';
import { planBuilders, ST, track } from '../../helpers/plans.js';
import type { AppServices } from '../../../src/server/services.js';

const { pco, sp } = useMockServers();
const { addPlan, seedServiceType } = planBuilders(pco, sp);

const NOW = new Date('2026-12-09T12:00:00Z');
const SUNDAY = new Date('2026-12-13T15:00:00Z');

let app: FastifyInstance;
let services: AppServices;
let cookie: string;

beforeEach(async () => {
  seedServiceType();
  ({ app, services } = await buildRouteTestApp({ now: NOW }));
  cookie = await setupOwner(app);
  await connectPco(app, cookie);
  await connectSpotify(app, cookie);
});

const post = (url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });
const lookups = () => sp.state.requests.filter((r) => r.includes('/v1/tracks/'));

describe('the stored track cache through the app services', () => {
  it('syncCtx() loads what earlier runs saved, so a later sync looks nothing up', async () => {
    addPlan('p1', SUNDAY, ['1', '3']);
    const res = await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    expect(res.statusCode, res.body).toBe(201);
    expect(lookups().length).toBe(2);
    expect(services.syncCtx().trackCache.size).toBe(2);

    sp.state.requests.length = 0;
    expect((await post('/api/sync/all')).statusCode).toBe(200);
    expect(lookups()).toEqual([]);
  });

  it('a person choosing a track asks Spotify fresh and stores the answer', async () => {
    addPlan('p1', SUNDAY, ['1']);
    await post('/api/mappings', { type: 'setlist', serviceTypeId: ST, playlist: { create: {} }, confirmReplace: false });
    sp.state.catalog.push(track('alt1'));
    sp.state.requests.length = 0;
    expect((await post('/api/review/choose', { songId: '1', arrangementId: null, trackId: 'alt1' })).statusCode).toBe(200);
    expect(lookups().some((r) => r.includes('/alt1'))).toBe(true);
    expect(services.syncCtx().trackCache.get('alt1')?.track?.id).toBe('alt1');
  });
});
