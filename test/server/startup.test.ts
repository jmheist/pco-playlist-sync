import { X509Certificate } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { createOwner } from '../../src/server/auth/users.js';
import { openDb } from '../../src/server/db/client.js';
import { DEFAULT_MIGRATIONS_DIR, migrate, SCHEMA_VERSION } from '../../src/server/db/migrate.js';
import type { RestartRequest } from '../../src/server/services.js';
import { startServer, type RunningServer, type StartOptions } from '../../src/server/index.js';
import { baseConfig, OWNER, sessionCookieOf } from '../helpers/app.js';
import { makeTempDir } from '../helpers/db.js';
import type { Config } from '../../src/server/config.js';

const running: RunningServer[] = [];
afterEach(async () => {
  while (running.length) await running.pop()!.close();
});

async function start(config: Partial<Config> & { dataDir: string }, opts: StartOptions = {}): Promise<RunningServer> {
  const s = await startServer({ ...baseConfig(), ...config }, { host: '127.0.0.1', webDir: null, initialSyncDelayMs: 60_000, ...opts });
  running.push(s);
  return s;
}

/** A DB at the current schema whose schema_meta then claims another version / compat floor. */
function seedDb(dbPath: string, backupDir: string, meta?: { schemaVersion: number; compatFloor: number }, withOwner = false): void {
  const db = openDb(dbPath);
  migrate(db, { appVersion: '0.9.0', backupDir });
  if (withOwner) createOwner(db, OWNER.email, OWNER.password);
  if (meta) {
    db.$client
      .prepare('UPDATE schema_meta SET schema_version = ?, compat_floor = ?, app_version = ? WHERE id = 1')
      .run(meta.schemaVersion, meta.compatFloor, '9.9.9');
  }
  db.$client.close();
}

function readMeta(dbPath: string): { schema_version: number; compat_floor: number; app_version: string } {
  const db = openDb(dbPath);
  try {
    return db.$client.prepare('SELECT schema_version, compat_floor, app_version FROM schema_meta WHERE id = 1').get() as never;
  } finally {
    db.$client.close();
  }
}

function collectingStream(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return { stream, text: () => chunks.join('') };
}

function httpsGet(url: string): Promise<{ status: number; body: string; cert: X509Certificate }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { rejectUnauthorized: false, agent: false }, (res) => {
      const raw = (res.socket as import('node:tls').TLSSocket).getPeerX509Certificate();
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, cert: raw! }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('startServer: database compatibility', () => {
  it('starts normally on a fresh data dir and migrates to the current schema', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir });
    expect(s.mode).toBe('normal');
    const res = await fetch(`${s.url}/api/health`);
    expect(await res.json()).toEqual({ status: 'ok', version: pkg.version });
    expect(readMeta(join(dir, 'app.db')).schema_version).toBe(SCHEMA_VERSION);
  });

  it('a DB two releases newer (compat floor above this app) starts in recovery mode', async () => {
    const { dir, dbPath, backupDir } = makeTempDir();
    seedDb(dbPath, backupDir, { schemaVersion: SCHEMA_VERSION + 2, compatFloor: SCHEMA_VERSION + 1 });
    const s = await start({ dataDir: dir });
    expect(s.mode).toBe('recovery');
    expect(await (await fetch(`${s.url}/api/health`)).json()).toEqual({ status: 'recovery', version: pkg.version });
    // Only health, sign-in and backups are served.
    expect((await fetch(`${s.url}/api/settings`)).status).toBe(404);
    expect((await fetch(`${s.url}/api/setup/status`)).status).toBe(404);
    // No users: nobody can sign in, so backups are refused here and the CLI is the way back.
    const list = await fetch(`${s.url}/api/backups`);
    expect(list.status).toBe(403);
    expect(await list.json()).toEqual({
      code: 'recovery_requires_cli',
      error: 'No users exist; restore from the command line: pps list-backups / pps restore-backup <file>',
    });
    const restore = await fetch(`${s.url}/api/backups/x.db/restore`, { method: 'POST' });
    expect(restore.status).toBe(403);
    // Not migrated or downgraded.
    expect(readMeta(dbPath)).toMatchObject({ schema_version: SCHEMA_VERSION + 2, compat_floor: SCHEMA_VERSION + 1 });
    // A static recovery page for any other GET.
    const page = await fetch(`${s.url}/`);
    expect(page.status).toBe(503);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    const html = await page.text();
    expect(html).toMatch(/newer version/i);
    expect(html).toContain('pps restore-backup');
    expect(html).toMatch(/has not been migrated/);
    expect(html).not.toMatch(/Nothing has been changed/);
  });

  it('recovery mode keeps owner auth when users exist, and restores without confirm', async () => {
    const { dir, dbPath, backupDir } = makeTempDir();
    seedDb(dbPath, backupDir, { schemaVersion: SCHEMA_VERSION + 2, compatFloor: SCHEMA_VERSION + 1 }, true);
    writeFileSync(join(backupDir, 'app-0.9.0-s1-2026-12-01T00-00-00-000Z.db'), readFileSync(dbPath));
    const restarts: RestartRequest[] = [];
    const s = await start({ dataDir: dir }, { restartApp: (r) => restarts.push(r) });
    expect((await fetch(`${s.url}/api/backups`)).status).toBe(401);
    const login = await s.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });
    expect(login.statusCode).toBe(200);
    const cookie = sessionCookieOf(login);
    const list = await s.app.inject({ method: 'GET', url: '/api/backups', headers: { cookie } });
    expect(list.json()).toEqual([expect.objectContaining({ file: 'app-0.9.0-s1-2026-12-01T00-00-00-000Z.db' })]);
    const restore = await s.app.inject({
      method: 'POST',
      url: '/api/backups/app-0.9.0-s1-2026-12-01T00-00-00-000Z.db/restore',
      headers: { cookie },
    });
    expect(restore.statusCode).toBe(202);
    expect(restarts).toHaveLength(1);
    expect(restarts[0]!.restoreFrom).toBe(join(backupDir, 'app-0.9.0-s1-2026-12-01T00-00-00-000Z.db'));
  });

  it('a DB one release newer with an ok compat floor starts normally without migrating', async () => {
    const { dir, dbPath, backupDir } = makeTempDir();
    seedDb(dbPath, backupDir, { schemaVersion: SCHEMA_VERSION + 1, compatFloor: SCHEMA_VERSION });
    const before = readdirSync(backupDir);
    const s = await start({ dataDir: dir });
    expect(s.mode).toBe('normal');
    expect(await (await fetch(`${s.url}/api/health`)).json()).toMatchObject({ status: 'ok' });
    expect(readMeta(dbPath)).toEqual({ schema_version: SCHEMA_VERSION + 1, compat_floor: SCHEMA_VERSION, app_version: '9.9.9' });
    expect(readdirSync(backupDir)).toEqual(before);
    expect((await fetch(`${s.url}/api/setup/status`)).status).toBe(200);
  });

  it('an older DB is backed up, then migrated', async () => {
    const { dir, dbPath, backupDir } = makeTempDir();
    // This app's migrations plus one more: the seeded DB (current schema) is then one release older.
    const migrationsDir = join(dir, 'migrations');
    mkdirSync(migrationsDir);
    for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR)) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(migrationsDir, f));
    const next = String(SCHEMA_VERSION + 1).padStart(4, '0');
    writeFileSync(join(migrationsDir, `${next}_extra.sql`), 'CREATE TABLE extra_t17 (id TEXT PRIMARY KEY);');
    seedDb(dbPath, backupDir);
    expect(readdirSync(backupDir)).toEqual([]);
    const s = await start({ dataDir: dir }, { migrationsDir });
    expect(s.mode).toBe('normal');
    expect(readMeta(dbPath)).toMatchObject({ schema_version: SCHEMA_VERSION + 1, app_version: pkg.version });
    const backups = readdirSync(backupDir);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(new RegExp(`^app-0\\.9\\.0-s${SCHEMA_VERSION}-.+\\.db$`));
  });
});

describe('startServer: failed migration', () => {
  it('leaves the schema unchanged, names the backup, and a retry reuses that backup', async () => {
    const { dir, dbPath, backupDir } = makeTempDir();
    const migrationsDir = join(dir, 'migrations');
    mkdirSync(migrationsDir);
    for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR)) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(migrationsDir, f));
    const next = String(SCHEMA_VERSION + 1).padStart(4, '0');
    writeFileSync(
      join(migrationsDir, `${next}_broken.sql`),
      'CREATE TABLE extra_t17 (id TEXT PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO no_such_table VALUES (1);',
    );
    seedDb(dbPath, backupDir);

    const err = (await start({ dataDir: dir }, { migrationsDir }).then(
      () => null,
      (e: unknown) => e,
    )) as Error;
    expect(err).toBeInstanceOf(Error);
    const backups = readdirSync(backupDir);
    expect(backups).toHaveLength(1);
    expect(err.message).toContain(
      `Database upgrade from schema ${SCHEMA_VERSION} to ${SCHEMA_VERSION + 1} failed; the database was not changed.`,
    );
    expect(err.message).toContain(`A backup was saved at ${join(backupDir, backups[0]!)}`);
    expect(err.message).toContain('To roll back, run the previous version.');
    expect((err.cause as Error).message).toMatch(/no_such_table/);
    expect(readMeta(dbPath)).toMatchObject({ schema_version: SCHEMA_VERSION, app_version: '0.9.0' });
    const db = openDb(dbPath);
    expect(db.$client.prepare("SELECT 1 FROM sqlite_master WHERE name = 'extra_t17'").get()).toBeUndefined();
    db.$client.close();

    // A crash-looping container must not pile up backups.
    await expect(start({ dataDir: dir }, { migrationsDir })).rejects.toThrow(backups[0]!);
    expect(readdirSync(backupDir)).toEqual(backups);

    // Once the data has changed since that backup, a fresh one is taken.
    await new Promise((r) => setTimeout(r, 5));
    const w = openDb(dbPath);
    w.$client.prepare("INSERT INTO settings (key, value_json) VALUES ('orgTimeZone', '\"UTC\"')").run();
    w.$client.close();
    await new Promise((r) => setTimeout(r, 5));
    await expect(start({ dataDir: dir }, { migrationsDir })).rejects.toThrow(/failed; the database was not changed/);
    expect(readdirSync(backupDir)).toHaveLength(2);
  });
});

describe('startServer: static UI', () => {
  function makeWebDir(dir: string): string {
    const web = join(dir, 'web');
    mkdirSync(join(web, 'assets'), { recursive: true });
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>PCO Playlist Sync</title><div id="root"></div>');
    writeFileSync(join(web, 'assets', 'app-abc123.js'), 'console.log("app")');
    return web;
  }

  it('serves files, falls back to index.html for app routes and keeps /api and /callback', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir }, { webDir: makeWebDir(dir) });

    const index = await fetch(`${s.url}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toMatch(/text\/html/);
    expect(await index.text()).toContain('PCO Playlist Sync');

    const deep = await fetch(`${s.url}/playlists/123`);
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain('id="root"');

    const asset = await fetch(`${s.url}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toMatch(/javascript/);
    expect(asset.headers.get('cache-control')).toMatch(/immutable/);

    // A missing asset is a 404, not the SPA page.
    expect((await fetch(`${s.url}/assets/missing.js`)).status).toBe(404);

    const api = await fetch(`${s.url}/api/nope`);
    expect(api.status).toBe(404);
    expect(api.headers.get('content-type')).toMatch(/application\/json/);

    // The Spotify redirect target is a server route, not the SPA.
    const cb = await fetch(`${s.url}/callback?code=abc&state=nope`, { redirect: 'manual' });
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/setup?spotifyError=failed');

    // No escaping the web folder.
    for (const url of ['/..%2f..%2fapp.db', '/..%2fsecret.key', '/assets/..%2f..%2f..%2fapp.db']) {
      const trav = await s.app.inject({ method: 'GET', url });
      expect(trav.statusCode).toBe(404);
      expect(trav.body).not.toContain('SQLite');
    }
  });

  it('never serves dotfiles, symlinks out of the web folder or traversal paths', async () => {
    const { dir } = makeTempDir();
    const web = makeWebDir(dir);
    writeFileSync(join(dir, 'outside.txt'), 'OUTSIDE-SECRET');
    symlinkSync(join(dir, 'outside.txt'), join(web, 'leak.txt'));
    symlinkSync(dir, join(web, 'up'));
    writeFileSync(join(web, '.env'), 'DOTFILE-SECRET');
    mkdirSync(join(web, '.hidden'));
    writeFileSync(join(web, '.hidden', 'x.js'), 'DOTDIR-SECRET');
    const s = await start({ dataDir: dir }, { webDir: web });
    for (const url of [
      '/leak.txt',
      '/up/outside.txt',
      '/.env',
      '/.hidden/x.js',
      '/../outside.txt',
      '/assets/../../outside.txt',
      '/%2e%2e/outside.txt',
      '/%2e%2e%2foutside.txt',
      '/assets/%2e%2e/%2e%2e/outside.txt',
    ]) {
      const res = await s.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toMatch(/SECRET/);
    }
  });

  it('starts without a built UI (dev/test): app routes 404, API still works', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir }, { webDir: join(dir, 'does-not-exist') });
    expect((await fetch(`${s.url}/`)).status).toBe(404);
    expect((await fetch(`${s.url}/api/health`)).status).toBe(200);
  });
});

describe('startServer: logging', () => {
  it('redacts callback code/state and key/password params from request logs', async () => {
    const { dir } = makeTempDir();
    const logs = collectingStream();
    const s = await start({ dataDir: dir, logLevel: 'info' }, { logStream: logs.stream });
    await fetch(`${s.url}/callback?code=SECRETCODE123&state=SECRETSTATE456`, { redirect: 'manual' });
    await fetch(`${s.url}/api/health?key=SECRETKEY789&password=SECRETPW000`);
    await fetch(`${s.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c', password: 'SECRETBODYPW' }),
    });
    await fetch(`${s.url}/api/invites/SECRETINVITE111`);
    const text = logs.text();
    expect(text).toContain('/callback?code=%5Bredacted%5D&state=%5Bredacted%5D');
    expect(text).toContain('/api/invites/[redacted]');
    expect(text).toContain('/api/health');
    for (const secret of ['SECRETINVITE111', 'SECRETCODE123', 'SECRETSTATE456', 'SECRETKEY789', 'SECRETPW000', 'SECRETBODYPW']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('startServer: scheduler', () => {
  it('skips the boot sync when PCO or Spotify is not connected', async () => {
    const { dir } = makeTempDir();
    const sync = vi.fn(async () => undefined);
    await start({ dataDir: dir }, { initialSyncDelayMs: 5, sync });
    await new Promise((r) => setTimeout(r, 50));
    expect(sync).not.toHaveBeenCalled();
  });

  it('runs one sync shortly after boot when both are connected, and stop on restore', async () => {
    const { dir } = makeTempDir();
    const sync = vi.fn(async () => undefined);
    const s = await start({ dataDir: dir }, { initialSyncDelayMs: 5, sync });
    s.services!.secrets.set('pco.appId', 'a');
    s.services!.secrets.set('pco.secret', 'b');
    s.services!.secrets.set('spotify.refreshToken', 'r');
    await new Promise((r) => setTimeout(r, 50));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(expect.anything(), 'schedule', { kind: 'system' });
    expect(s.services!.beforeRestart).toHaveLength(1);
    s.services!.beforeRestart[0]!();
    expect(s.scheduler!.nextRunAt()).toBeNull();
  });

  it('reschedules when the sync interval setting changes', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir });
    const t0 = Date.now();
    expect(s.scheduler!.nextRunAt()!.getTime() - t0).toBeGreaterThan(59 * 60_000);
    s.services!.settings.set('syncIntervalMinutes', 15, { kind: 'system' });
    const due = s.scheduler!.nextRunAt()!.getTime() - Date.now();
    expect(due).toBeLessThanOrEqual(15 * 60_000);
    expect(due).toBeGreaterThan(14 * 60_000);
  });

  it('close() stops the scheduler, closes the server and the database', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir });
    running.pop();
    await s.close();
    expect(s.scheduler!.nextRunAt()).toBeNull();
    expect(s.services!.db.$client.open).toBe(false);
    await expect(fetch(`${s.url}/api/health`)).rejects.toThrow();
  });
});

describe('startServer: proxy and upstream config', () => {
  it('TRUST_PROXY makes the forwarded protocol count (Spotify direct redirect over HTTPS)', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir, trustProxy: true });
    const owner = await s.app.inject({ method: 'POST', url: '/api/setup/owner', payload: OWNER });
    const cookie = sessionCookieOf(owner);
    await s.app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const startRes = await s.app.inject({
      method: 'POST',
      url: '/api/connections/spotify/start',
      headers: { cookie, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'sync.example.org' },
    });
    expect(startRes.json()).toMatchObject({ redirectUri: 'https://sync.example.org/callback', mode: 'direct' });
  });

  it('without TRUST_PROXY forwarded headers are ignored', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir });
    const owner = await s.app.inject({ method: 'POST', url: '/api/setup/owner', payload: OWNER });
    const cookie = sessionCookieOf(owner);
    await s.app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const startRes = await s.app.inject({
      method: 'POST',
      url: '/api/connections/spotify/start',
      headers: { cookie, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'sync.example.org' },
    });
    expect(startRes.json()).toMatchObject({ redirectUri: 'http://127.0.0.1:8888/callback', mode: 'paste' });
  });

  it('sends Spotify sign-in to the configured accounts base URL', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir, spotifyAccountsBaseUrl: 'http://127.0.0.1:9/accounts' });
    const owner = await s.app.inject({ method: 'POST', url: '/api/setup/owner', payload: OWNER });
    const cookie = sessionCookieOf(owner);
    await s.app.inject({
      method: 'PUT',
      url: '/api/connections/spotify/app',
      headers: { cookie },
      payload: { clientId: 'client-id', clientSecret: 'client-secret' },
    });
    const startRes = await s.app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } });
    expect(startRes.json<{ authorizeUrl: string }>().authorizeUrl).toMatch(/^http:\/\/127\.0\.0\.1:9\/accounts\/authorize\?/);
  });
});

describe('startServer: TLS', () => {
  it('TLS_MODE=selfsigned serves HTTPS with a generated certificate that is reused on restart', async () => {
    const { dir } = makeTempDir();
    const s = await start({ dataDir: dir, tlsMode: 'selfsigned', publicHostname: 'sync.example.lan' });
    expect(s.url).toMatch(/^https:\/\//);
    const res = await httpsGet(`${s.url}/api/health`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ status: 'ok' });
    expect(res.cert.subjectAltName).toContain('DNS:sync.example.lan');
    expect(res.cert.subjectAltName).toContain('DNS:localhost');
    expect(res.cert.subjectAltName).toContain('IP Address:127.0.0.1');
    expect(existsSync(join(dir, 'tls', 'cert.pem'))).toBe(true);
    expect(existsSync(join(dir, 'tls', 'key.pem'))).toBe(true);
    const fp = res.cert.fingerprint256;
    await running.pop()!.close();

    const again = await start({ dataDir: dir, tlsMode: 'selfsigned', publicHostname: 'sync.example.lan' });
    expect((await httpsGet(`${again.url}/api/health`)).cert.fingerprint256).toBe(fp);
  }, 30_000);

  it('TLS_MODE=files uses <dataDir>/tls/cert.pem and key.pem', async () => {
    const { dir } = makeTempDir();
    const gen = await start({ dataDir: dir, tlsMode: 'selfsigned' });
    await running.pop()!.close();
    expect(gen).toBeDefined();
    const s = await start({ dataDir: dir, tlsMode: 'files' });
    const res = await httpsGet(`${s.url}/api/health`);
    expect(res.status).toBe(200);
  }, 30_000);

  it('TLS_MODE=files without the files fails with a clear error', async () => {
    const { dir } = makeTempDir();
    await expect(start({ dataDir: dir, tlsMode: 'files' })).rejects.toThrow(/cert\.pem.*key\.pem|TLS_MODE=files/);
  });

  it('close() stops waiting for a hung sync after the shutdown timeout and warns', async () => {
    const { dir } = makeTempDir();
    const log = collectingStream();
    const s = await start(
      { dataDir: dir, logLevel: 'info' },
      { logStream: log.stream, shutdownSyncWaitMs: 50, syncIdle: () => new Promise<void>(() => undefined) },
    );
    running.pop();
    await s.close();
    expect(log.text()).toMatch(/sync was still running after/);
  });
});
