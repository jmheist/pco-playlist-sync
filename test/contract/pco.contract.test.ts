// Live Planning Center contract check. READ ONLY: it uses the app's GET-only PCO client and nothing else.
import { describe, expect, it } from 'vitest';
import { createPcoClient } from '../../src/server/pco/client.js';
import { createPcoHttp } from '../../src/server/pco/http.js';

const appId = process.env.PCO_APP_ID;
const secret = process.env.PCO_SECRET;

describe.skipIf(!appId || !secret)('PCO live contract (read only)', () => {
  const client = createPcoClient(createPcoHttp({ appId: appId!, secret: secret! }));

  it('lists service types', async () => {
    const types = await client.listServiceTypes();
    expect(types.length).toBeGreaterThan(0);
    for (const t of types) {
      expect(t.id).toMatch(/^\d+$/);
      expect(typeof t.name).toBe('string');
    }
  });

  it('reads the songs of one plan', async () => {
    const types = await client.listServiceTypes();
    const to = new Date(Date.now() + 120 * 24 * 3600 * 1000);
    const from = new Date(Date.now() - 365 * 24 * 3600 * 1000);
    for (const type of types) {
      const plans = await client.listPlans(type.id, { from, to });
      const withSongs = plans.find((p) => p.songCount > 0);
      if (!withSongs) continue;
      const songs = await client.getPlanSongs(type.id, withSongs.id);
      expect(songs.length).toBeGreaterThan(0);
      for (const s of songs) {
        expect(s.songId).toMatch(/^\d+$/);
        expect(s.title.length).toBeGreaterThan(0);
        expect(Array.isArray(s.links)).toBe(true);
      }
      return;
    }
    // A church with no songs in the window is a valid state, not a contract break.
    console.warn('No plan with songs found in the last year / next 120 days; song read not exercised.');
  });
});
