import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildRouteTestApp, connectPco, connectSpotify, setupOwner, useMockServers } from '../../helpers/app.js';

useMockServers();

describe('secret.key mismatch (DB restored without its key, or key replaced)', () => {
  it('keeps the app usable, flags both connections for reconnect, and recovers on reconnect', async () => {
    const keyA = randomBytes(32);
    const first = await buildRouteTestApp({ secretKey: keyA });
    const cookie = await setupOwner(first.app);
    await connectPco(first.app, cookie);
    await connectSpotify(first.app, cookie);
    await first.app.close();

    const warn = vi.fn();
    const testDb = { db: first.db, dir: first.dataDir, dbPath: `${first.dataDir}/app.db`, backupDir: first.backupDir };
    const { app } = await buildRouteTestApp({ secretKey: randomBytes(32), testDb, warn });

    const status = await app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ needsOwner: false, pcoConnected: false, spotifyConnected: false });

    const conns = await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie } });
    expect(conns.statusCode).toBe(200);
    expect(conns.json()).toMatchObject({
      pco: { connected: false, needsReconnect: true },
      spotify: { connected: false, needsReconnect: true },
    });
    expect(warn).toHaveBeenCalledWith(
      'stored pco.secret cannot be decrypted with the current secret.key; reconnect or restore the original key',
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/pco-secret|client-secret|refresh-/);

    // Reconnecting PCO (GET-only against the mock) re-encrypts with the current key.
    await connectPco(app, cookie);
    const after = (await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie } })).json();
    expect(after.pco).toMatchObject({ connected: true, needsReconnect: false, orgName: 'Riverside Example Church' });

    await connectSpotify(app, cookie);
    const again = (await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie } })).json();
    expect(again.spotify).toMatchObject({ connected: true, needsReconnect: false });
  });
});
