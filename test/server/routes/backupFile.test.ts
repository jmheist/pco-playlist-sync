import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { createBackup } from '../../../src/server/backup/backup.js';
import { openDb } from '../../../src/server/db/client.js';
import { SCHEMA_VERSION } from '../../../src/server/db/migrate.js';
import { secrets, sessions, users } from '../../../src/server/db/schema.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { createAppServices } from '../../../src/server/services.js';
import { buildRouteTestApp, connectPco, OWNER, sessionCookieOf, setupOwner, useMockServers } from '../../helpers/app.js';
import { trackDb } from '../../helpers/db.js';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

useMockServers();

const octet = { 'content-type': 'application/octet-stream' };

async function adminCookie(app: Awaited<ReturnType<typeof buildRouteTestApp>>['app'], owner: string): Promise<string> {
  const inv = await app.inject({ method: 'POST', url: '/api/users/invites', headers: { cookie: owner } });
  const token = inv.json<{ url: string }>().url.split('/invite/')[1]!;
  const acc = await app.inject({
    method: 'POST',
    url: `/api/invites/${token}/accept`,
    payload: { email: 'admin@example.org', password: 'another long password' },
  });
  return sessionCookieOf(acc);
}

/** A copy of the live DB (as a backup file's bytes) with the schema version overridden. */
function dbBytes(dbPath: string, dir: string, schemaVersion?: number): Buffer {
  const file = createBackup(dbPath, dir, { schemaVersion: 1, appVersion: '0.0.0-test' });
  if (schemaVersion !== undefined) {
    const d = new Database(file);
    d.prepare('UPDATE schema_meta SET schema_version = ? WHERE id = 1').run(schemaVersion);
    d.close();
  }
  return readFileSync(file);
}

describe('GET /api/backups/download', () => {
  it('owner gets a stripped copy; the live DB keeps its secrets and sessions; the temp file is removed', async () => {
    const { app, db, dataDir } = await buildRouteTestApp({ now: new Date('2026-12-09T03:00:00Z') });
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    const liveSecrets = db.select().from(secrets).all().length;
    expect(liveSecrets).toBeGreaterThan(0);

    const res = await app.inject({ method: 'GET', url: '/api/backups/download', headers: { cookie } });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    // 03:00 UTC on Dec 9 is still Dec 8 in the org's zone (connectPco sets America/Chicago).
    expect(res.headers['content-disposition']).toBe('attachment; filename="pco-playlist-sync-backup-2026-12-08.db"');

    const out = join(dataDir, 'downloaded.db');
    writeFileSync(out, res.rawPayload);
    const copy = new Database(out, { readonly: true });
    expect(copy.prepare('SELECT count(*) n FROM secrets').get()).toEqual({ n: 0 });
    expect(copy.prepare('SELECT count(*) n FROM sessions').get()).toEqual({ n: 0 });
    expect((copy.prepare('SELECT count(*) n FROM settings').get() as { n: number }).n).toBeGreaterThan(0);
    expect((copy.prepare('SELECT count(*) n FROM users').get() as { n: number }).n).toBe(1);
    copy.close();
    expect(res.rawPayload.includes(Buffer.from('pco-secret'))).toBe(false);

    expect(db.select().from(secrets).all()).toHaveLength(liveSecrets);
    expect(db.select().from(sessions).all().length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(readdirSync(join(dataDir, 'tmp'))).toEqual([]));
    expect(queryAudit(db, { action: 'backup.downloaded', limit: 5 }).items).toHaveLength(1);
  });

  it('is owner only', async () => {
    const { app } = await buildRouteTestApp();
    const owner = await setupOwner(app);
    const admin = await adminCookie(app, owner);
    expect((await app.inject({ method: 'GET', url: '/api/backups/download', headers: { cookie: admin } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/backups/download' })).statusCode).toBe(401);
  });
});

describe('POST /api/backups/upload', () => {
  it('refuses random bytes (400 not_a_backup) and leaves nothing behind', async () => {
    const { app, dataDir, backupDir } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie, ...octet }, payload: randomBytes(4096) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('not_a_backup');
    expect(readdirSync(backupDir)).toEqual([]);
    expect(existsSync(join(dataDir, 'tmp')) ? readdirSync(join(dataDir, 'tmp')) : []).toEqual([]);
  });

  it('refuses SQLite without schema_meta', async () => {
    const { app, dataDir } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const f = join(dataDir, 'other.db');
    const d = new Database(f);
    d.exec('CREATE TABLE x (a)');
    d.close();
    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie, ...octet }, payload: readFileSync(f) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('not_a_backup');
  });

  it('refuses more than 200 MB with 413 too_large', async () => {
    const { app, backupDir } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/backups/upload',
      headers: { cookie, ...octet },
      payload: Buffer.alloc(200 * 1024 * 1024 + 1),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('too_large');
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it('refuses a truncated copy of a valid backup (400 not_a_backup) and files nothing', async () => {
    const { app, dbPath, backupDir, dataDir } = await uploadFixture();
    const bytes = dbBytes(dbPath, join(backupDir, '..', 'scratch'));
    const res = await app.inject({
      method: 'POST', url: '/api/backups/upload', headers: { cookie: await cookieFor(app), ...octet }, payload: bytes.subarray(0, bytes.length - 8192),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'not_a_backup' });
    expect(readdirSync(backupDir)).toEqual([]);
    expect(existsSync(join(dataDir, 'tmp')) ? readdirSync(join(dataDir, 'tmp')) : []).toEqual([]);
  });

  it('refuses a copy with a damaged page even though schema_meta still reads (quick_check)', async () => {
    const { app, dbPath, backupDir } = await uploadFixture();
    const file = createBackup(dbPath, join(backupDir, '..', 'scratch'), { schemaVersion: 1, appVersion: '0.0.0-test' });
    const d = new Database(file, { readonly: true });
    const root = (d.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'users'").get() as { rootpage: number }).rootpage;
    const pageSize = d.pragma('page_size', { simple: true }) as number;
    d.close();
    const bytes = readFileSync(file);
    bytes.fill(0xff, (root - 1) * pageSize, (root - 1) * pageSize + 64); // scribble over the users table's first page
    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie: await cookieFor(app), ...octet }, payload: bytes });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'not_a_backup', error: expect.stringMatching(/complete backup/) });
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it('refuses a file that has schema_meta but not the core tables', async () => {
    const { app, dataDir, backupDir } = await uploadFixture();
    const f = join(dataDir, 'partial.db');
    const d = new Database(f);
    d.exec("CREATE TABLE schema_meta (id integer PRIMARY KEY, schema_version integer NOT NULL, compat_floor integer NOT NULL, app_version text NOT NULL); INSERT INTO schema_meta VALUES (1, 1, 1, '0.0.0')");
    d.close();
    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie: await cookieFor(app), ...octet }, payload: readFileSync(f) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('not_a_backup');
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it('keeps a very long app version out of the stored file name', async () => {
    const { app, dbPath, backupDir } = await uploadFixture();
    const file = createBackup(dbPath, join(backupDir, '..', 'scratch'), { schemaVersion: 1, appVersion: '0.0.0-test' });
    const d = new Database(file);
    d.prepare('UPDATE schema_meta SET app_version = ? WHERE id = 1').run('9.'.repeat(200));
    d.close();
    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie: await cookieFor(app), ...octet }, payload: readFileSync(file) });
    expect(res.statusCode, res.body).toBe(200);
    const name = res.json<{ file: string }>().file;
    expect(name.length).toBeLessThan(120);
    expect(name).toMatch(/^app-9\.9\.[^-]*-uploaded-s\d+-/);
    expect((await app.inject({ method: 'GET', url: '/api/backups', headers: { cookie: await cookieFor(app) } })).json<{ file: string }[]>().map((b) => b.file)).toContain(name);
  });

  it('refuses a backup from a newer schema with 409 backup_too_new', async () => {
    const { app, dbPath, backupDir } = await uploadFixture();
    const res = await app.inject({
      method: 'POST',
      url: '/api/backups/upload',
      headers: { cookie: await cookieFor(app), ...octet },
      payload: dbBytes(dbPath, join(backupDir, '..', 'scratch'), SCHEMA_VERSION + 1),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'backup_too_new', error: 'This backup is from a newer version of the app. Update this install first.' });
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it('files a valid backup so GET /api/backups lists it; non-owners are refused; restore then uses the normal call', async () => {
    const { app, dbPath, backupDir, restarts } = await uploadFixture();
    const cookie = await cookieFor(app);
    const bytes = dbBytes(dbPath, join(backupDir, '..', 'scratch'));
    const admin = await adminCookie(app, cookie);
    expect((await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie: admin, ...octet }, payload: bytes })).statusCode).toBe(403);

    const res = await app.inject({ method: 'POST', url: '/api/backups/upload', headers: { cookie, ...octet }, payload: bytes });
    expect(res.statusCode, res.body).toBe(200);
    const { file } = res.json<{ file: string }>();
    expect(file).toMatch(/^app-0\.0\.0-test-uploaded-s\d+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);
    const list = await app.inject({ method: 'GET', url: '/api/backups', headers: { cookie } });
    expect(list.json<{ file: string }[]>().map((b) => b.file)).toContain(file);

    const restore = await app.inject({ method: 'POST', url: `/api/backups/${file}/restore`, headers: { cookie }, payload: { confirm: true } });
    expect(restore.statusCode).toBe(202);
    expect(restarts[0]!.restoreFrom).toBe(join(backupDir, file));
  });

  it('the raw-bytes parser exists only on the upload routes', async () => {
    const { app } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    const res = await app.inject({ method: 'POST', url: '/api/sync', headers: { cookie, ...octet }, payload: Buffer.from('x') });
    expect(res.statusCode).toBe(415);
  });
});

async function uploadFixture() {
  const built = await buildRouteTestApp();
  const cookie = await setupOwner(built.app);
  cookies.set(built.app, cookie);
  return { ...built, dbPath: join(built.dataDir, 'app.db') };
}
const cookies = new WeakMap<object, string>();
const cookieFor = async (app: object) => cookies.get(app)!;

describe('POST /api/setup/restore', () => {
  it('with no users: 202 and restartApp gets the saved path; the file is listed', async () => {
    const source = await buildRouteTestApp();
    await setupOwner(source.app);
    const bytes = dbBytes(join(source.dataDir, 'app.db'), join(source.dataDir, 'scratch'));

    const { app, backupDir, restarts } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: bytes });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ restarting: true });
    expect(restarts).toHaveLength(1);
    expect(restarts[0]!.actor).toEqual({ kind: 'system' });
    expect(readdirSync(backupDir)).toEqual([expect.stringMatching(/^app-0\.0\.0-test-uploaded-s\d+-/)]);
    expect(restarts[0]!.restoreFrom).toBe(join(backupDir, readdirSync(backupDir)[0]!));
    // From here the app answers 503 until the process restarts.
    expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).statusCode).toBe(503);
  });

  it('refuses a truncated copy of a valid backup and restores nothing', async () => {
    const source = await buildRouteTestApp();
    await setupOwner(source.app);
    const bytes = dbBytes(join(source.dataDir, 'app.db'), join(source.dataDir, 'scratch'));
    const { app, backupDir, restarts } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: bytes.subarray(0, bytes.length - 8192) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('not_a_backup');
    expect(readdirSync(backupDir)).toEqual([]);
    expect(restarts).toEqual([]);
  });

  it('refuses a backup with no owner account (400 not_a_backup) and restores nothing', async () => {
    const source = await buildRouteTestApp(); // never set up: no users
    const bytes = dbBytes(join(source.dataDir, 'app.db'), join(source.dataDir, 'scratch'));
    const { app, backupDir, restarts, dataDir } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: bytes });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'not_a_backup', error: expect.stringMatching(/no owner account/i) });
    expect(readdirSync(backupDir)).toEqual([]);
    expect(restarts).toEqual([]);
    expect(existsSync(join(dataDir, 'tmp')) ? readdirSync(join(dataDir, 'tmp')) : []).toEqual([]);
  });

  it('refuses with 409 when another restore starts while the file is still uploading, and cleans up', async () => {
    const source = await buildRouteTestApp();
    await setupOwner(source.app);
    const bytes = dbBytes(join(source.dataDir, 'app.db'), join(source.dataDir, 'scratch'));
    const { app, backupDir, restarts, services, dataDir } = await buildRouteTestApp();
    const half = Math.floor(bytes.length / 2);
    const body = Readable.from(
      (async function* () {
        yield bytes.subarray(0, half);
        services.restarting = true; // a restore starts elsewhere mid-upload
        yield bytes.subarray(half);
      })(),
    );
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: body });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('restart_in_progress');
    expect(readdirSync(backupDir)).toEqual([]);
    expect(restarts).toEqual([]);
    expect(existsSync(join(dataDir, 'tmp')) ? readdirSync(join(dataDir, 'tmp')) : []).toEqual([]);
  });

  it('refuses once an owner exists (403 owner_exists) and files nothing', async () => {
    const { app, backupDir, restarts } = await buildRouteTestApp();
    await setupOwner(app);
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: randomBytes(64) });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('owner_exists');
    expect(readdirSync(backupDir)).toEqual([]);
    expect(restarts).toEqual([]);
  });

  it('applies the same file checks and does not restart on a bad file', async () => {
    const { app, backupDir, restarts } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: octet, payload: randomBytes(64) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('not_a_backup');
    expect(readdirSync(backupDir)).toEqual([]);
    expect(restarts).toEqual([]);
  });

  it('still refuses a cross-origin request', async () => {
    const { app } = await buildRouteTestApp();
    const res = await app.inject({ method: 'POST', url: '/api/setup/restore', headers: { ...octet, origin: 'https://evil.example' }, payload: randomBytes(64) });
    expect(res.statusCode).toBe(403);
  });
});

describe('restoring a stripped backup', () => {
  it('starts services without secrets: nothing connected, no throw, people and settings kept', async () => {
    const { app, dataDir, db } = await buildRouteTestApp();
    const cookie = await setupOwner(app);
    await connectPco(app, cookie);
    const res = await app.inject({ method: 'GET', url: '/api/backups/download', headers: { cookie } });
    const f = join(dataDir, 'stripped.db');
    writeFileSync(f, res.rawPayload);

    const restored = trackDb(openDb(f));
    const services = createAppServices({ db: restored, secretKey: randomBytes(32) });
    expect(services.pcoConnected()).toBe(false);
    expect(services.spotifyConnected()).toBe(false);
    expect(services.settings.get('orgTimeZone')).toBe('America/Chicago');
    expect(restored.select().from(users).all().map((u) => u.email)).toEqual([OWNER.email]);
    expect(db.select().from(secrets).all().length).toBeGreaterThan(0);
  });
});

describe('GET /api/backups/download: usage report', () => {
  it('leaves the last usage report out of the downloaded copy', async () => {
    const { app, db, dataDir } = await buildRouteTestApp({ now: new Date('2026-12-09T03:00:00Z') });
    const cookie = await setupOwner(app);
    createSettings(db).set('reportingLastReport', { sentAt: 1, body: '{"installId":"secret-iid"}' }, { kind: 'system' }, { action: 'reporting.sent', targetType: 'reporting' });
    const res = await app.inject({ method: 'GET', url: '/api/backups/download', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const out = join(dataDir, 'downloaded-report.db');
    writeFileSync(out, res.rawPayload);
    const copy = new Database(out, { readonly: true });
    expect(copy.prepare("SELECT count(*) n FROM settings WHERE key = 'reportingLastReport'").get()).toEqual({ n: 0 });
    copy.close();
    expect(res.rawPayload.includes(Buffer.from('secret-iid'))).toBe(false);
    expect(createSettings(db).get('reportingLastReport')).not.toBeNull();
  });
});
