import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { buildApp } from '../../src/server/app.js';
import { resetLoginLimiter } from '../../src/server/auth/users.js';
import { loadConfig, type Config } from '../../src/server/config.js';
import type { Db } from '../../src/server/db/client.js';
import { createAppServices, type AppServices, type RestartRequest } from '../../src/server/services.js';
import { createPcoMock } from '../mocks/pco.js';
import { createSpotifyMock } from '../mocks/spotify.js';
import { makeTestDb, type TempDb } from './db.js';

/** Config with every default (as with an empty environment), on port 0 with logging off. */
// reportingUrl '': tests never point at the real reporting Worker.
export const baseConfig = (): Config => ({ ...loadConfig({}), port: 0, dataDir: '/tmp/pco-playlist-sync-test', logLevel: 'silent', reportingUrl: '' });

/** Health-only app (no services). */
export async function buildTestApp(): Promise<FastifyInstance> {
  return buildApp({ config: baseConfig(), version: pkg.version });
}

/**
 * Starts msw with the PCO and Spotify mocks for the calling test file (unhandled requests fail).
 * Call at module top level.
 */
export function useMockServers() {
  const pco = createPcoMock();
  const sp = createSpotifyMock();
  const server = setupServer(...pco.handlers, ...sp.handlers);
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    server.resetHandlers();
    try {
      pco.assertNoWrites();
      sp.assertNoExplicitWrites();
    } finally {
      pco.reset(); // keeps violations, so the global guards in test/setup.ts still see them
      sp.reset();
    }
  });
  afterAll(() => server.close());
  return { pco, sp, server };
}

const openApps: FastifyInstance[] = [];
afterEach(async () => {
  while (openApps.length) await openApps.pop()!.close();
});

export interface RouteTestApp {
  app: FastifyInstance;
  db: Db;
  services: AppServices;
  /** Mutable clock used by the services. */
  clock: { now: Date };
  /** The app's DATA_DIR (temp) and its backups folder. */
  dataDir: string;
  backupDir: string;
  /** restartApp calls recorded instead of exiting. */
  restarts: RestartRequest[];
}

/** Full app on a fresh temp DB with real services (network goes to the msw mocks). */
export async function buildRouteTestApp(
  opts: {
    config?: Partial<Config>;
    now?: Date;
    schemaTooNew?: boolean;
    fetch?: typeof fetch;
    version?: string;
    /** Replaces the recorder (e.g. to throw). */
    restartApp?: (r: RestartRequest) => void;
    /** Secret-store key (default: random). */
    secretKey?: Buffer;
    /** Reuse an existing test DB (e.g. to restart the app on the same data with another key). */
    testDb?: TempDb;
    /** Secret-store warnings (default: console.warn). */
    warn?: (msg: string) => void;
  } = {},
): Promise<RouteTestApp> {
  resetLoginLimiter();
  const { db, dir, backupDir } = opts.testDb ?? makeTestDb();
  const clock = { now: opts.now ?? new Date('2026-12-09T12:00:00Z') };
  const restarts: RestartRequest[] = [];
  const services = createAppServices({
    db,
    secretKey: opts.secretKey ?? randomBytes(32),
    ...(opts.warn ? { warn: opts.warn } : {}),
    now: () => clock.now,
    restartApp: opts.restartApp ?? ((r) => restarts.push(r)),
    ...(opts.schemaTooNew !== undefined ? { schemaTooNew: opts.schemaTooNew } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const app = await buildApp({ config: { ...baseConfig(), dataDir: dir, ...opts.config }, version: opts.version ?? pkg.version, services });
  openApps.push(app);
  return { app, db, services, clock, dataDir: dir, backupDir, restarts };
}

// ---- Route-test flows -------------------------------------------------------------------------

export const OWNER = { email: 'owner@example.org', password: 'correct horse battery' };

/** `sid=<token>` from a response's Set-Cookie header (throws if absent). */
export function sessionCookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const all = Array.isArray(raw) ? raw : [raw];
  const c = all.find((v): v is string => typeof v === 'string' && v.startsWith('sid='));
  if (!c) throw new Error('no session cookie');
  return c.split(';')[0]!;
}

export async function setupOwner(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/setup/owner', payload: OWNER });
  if (res.statusCode !== 201) throw new Error(`setup owner failed: ${res.statusCode} ${res.body}`);
  return sessionCookieOf(res);
}

export async function connectPco(app: FastifyInstance, cookie: string): Promise<void> {
  const res = await app.inject({
    method: 'PUT',
    url: '/api/connections/pco',
    headers: { cookie },
    payload: { appId: 'app-id', secret: 'pco-secret' },
  });
  if (res.statusCode !== 200) throw new Error(`connect pco failed: ${res.statusCode} ${res.body}`);
}

/** Paste-back flow against the Spotify mock. */
export async function connectSpotify(app: FastifyInstance, cookie: string): Promise<void> {
  const put = await app.inject({
    method: 'PUT',
    url: '/api/connections/spotify/app',
    headers: { cookie },
    payload: { clientId: 'client-id', clientSecret: 'client-secret' },
  });
  if (put.statusCode !== 200) throw new Error(`spotify app failed: ${put.statusCode} ${put.body}`);
  const start = await app.inject({ method: 'POST', url: '/api/connections/spotify/start', headers: { cookie } });
  const state = new URL(start.json<{ authorizeUrl: string }>().authorizeUrl).searchParams.get('state');
  const done = await app.inject({
    method: 'POST',
    url: '/api/connections/spotify/complete',
    headers: { cookie },
    payload: { callbackUrl: `http://127.0.0.1:8888/callback?code=abc&state=${state}` },
  });
  if (done.statusCode !== 200) throw new Error(`spotify complete failed: ${done.statusCode} ${done.body}`);
}
