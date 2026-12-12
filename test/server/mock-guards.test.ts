import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { createPcoMock, pcoMockRegistry } from '../mocks/pco.js';
import { createSpotifyMock, spotifyMockRegistry, SPOTIFY_API_BASE } from '../mocks/spotify.js';
import type { SpotifyTrack } from '../../src/shared/types.js';

// Regression: the global guards in test/setup.ts run after per-file afterEach hooks (vitest runs them in
// reverse), so mock.reset() must never drop recorded violations before the guard sees them.
const pco = createPcoMock();
const sp = createSpotifyMock();
const server = setupServer(...pco.handlers, ...sp.handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  pco.reset();
  sp.reset();
});
afterAll(() => server.close());

const track = (id: string, explicit: boolean): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: id, artists: ['A'], album: 'Al', albumArtUrl: null, durationMs: 1, explicit,
});
const auth = { authorization: 'Bearer tok', 'content-type': 'application/json' };

describe('PCO mock write guard', () => {
  it('keeps a recorded violation through reset() and clearPco(), visible to the global guard', async () => {
    await fetch('https://api.planningcenteronline.com/services/v2/songs', { method: 'POST', body: '{}' });
    const recorded = pco.state.violations;
    pco.reset();
    pco.clearPco();
    pco.seedPco({});
    expect(pco.state.violations).toBe(recorded);
    expect(pco.state.violations).toEqual(['PCO write attempted: POST /services/v2/songs']);
    expect(pcoMockRegistry.some((s) => s.violations.length === 1)).toBe(true);
    expect(() => pco.assertNoWrites()).toThrow(/PCO write attempted/);
    pco.state.violations.length = 0; // deliberate; the global guard would otherwise fail this test
  });
});

describe('Spotify mock explicit guard', () => {
  const setup = () => {
    sp.seed({ catalog: [track('clean', false), track('dirty', true)] });
    sp.state.playlists.set('p', { ownerId: sp.state.me.id, name: 'P', public: false, trackUris: [], snapshotId: 'snap-0' });
  };

  it('records a violation for an explicit or unknown URI on PUT and POST items, and keeps it through reset()', async () => {
    setup();
    await fetch(`${SPOTIFY_API_BASE}/v1/playlists/p/items`, { method: 'PUT', headers: auth, body: JSON.stringify({ uris: ['spotify:track:clean', 'spotify:track:dirty'] }) });
    await fetch(`${SPOTIFY_API_BASE}/v1/playlists/p/items`, { method: 'POST', headers: auth, body: JSON.stringify({ uris: ['spotify:track:nope'] }) });
    const recorded = sp.state.violations;
    sp.reset();
    expect(sp.state.violations).toBe(recorded);
    expect(sp.state.violations).toEqual([
      'Spotify playlist write with explicit or unknown track(s): spotify:track:dirty',
      'Spotify playlist write with explicit or unknown track(s): spotify:track:nope',
    ]);
    expect(spotifyMockRegistry.some((s) => s.violations.length === 2)).toBe(true);
    sp.state.violations.length = 0; // deliberate
  });

  it('records nothing for clean catalog tracks', async () => {
    setup();
    await fetch(`${SPOTIFY_API_BASE}/v1/playlists/p/items`, { method: 'PUT', headers: auth, body: JSON.stringify({ uris: ['spotify:track:clean'] }) });
    expect(sp.state.violations).toEqual([]);
  });
});
