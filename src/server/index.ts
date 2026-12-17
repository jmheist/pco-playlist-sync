import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Actor } from './audit/audit.js';
import { buildApp } from './app.js';
import { loadConfig, type Config } from './config.js';
import { openDb } from './db/client.js';
import { checkCompat, dbSchemaVersion, DEFAULT_MIGRATIONS_DIR, migrate, schemaVersionIn } from './db/migrate.js';
import type { LogStream } from './logging.js';
import { startReporter } from './reporting/reporter.js';
import { loadOrCreateKey } from './secrets/crypto.js';
import { createAppServices, type AppServices, type RestartRequest } from './services.js';
import { createSettings } from './settings/settings.js';
import { syncAll, syncIdle, type SyncCtx } from './sync/runner.js';
import { startScheduler, type Scheduler, type SchedulerOptions } from './sync/scheduler.js';
import { loadTls } from './tls.js';
import { repoFromPackage } from './updates/check.js';

interface PackageJson {
  version: string;
  repository?: unknown;
}

// src/server and dist/server are both two levels below the project root.
const readPackage = (): PackageJson =>
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as PackageJson;

/** The built UI: dist/web beside dist/server when running the build, <root>/dist/web when running from src. */
function defaultWebDir(): string | null {
  const candidates = [fileURLToPath(new URL('../web', import.meta.url)), fileURLToPath(new URL('../../dist/web', import.meta.url))];
  return candidates.find((d) => existsSync(join(d, 'index.html'))) ?? null;
}

const SYSTEM: Actor = { kind: 'system' };
const DEFAULT_INITIAL_SYNC_DELAY_MS = 15_000;
const DEFAULT_SHUTDOWN_SYNC_WAIT_MS = 90_000;

export interface StartOptions {
  /** App version (default: package.json). */
  version?: string;
  /** Listen address (default 0.0.0.0). */
  host?: string;
  /** Built UI folder; null serves none (default: dist/web if built). */
  webDir?: string | null;
  /** Test seam: a different migrations folder (its file count is "this app's" schema version). */
  migrationsDir?: string;
  logStream?: LogStream;
  /** Delay before the one sync after boot (default 15 s). */
  initialSyncDelayMs?: number;
  /** Test seam for the scheduled and boot syncs (default syncAll). */
  sync?: SchedulerOptions['sync'];
  /** Test seam: replaces the restore-and-exit restart. */
  restartApp?: (req: RestartRequest) => void;
  /** Longest close() waits for a running sync before continuing the shutdown (default 90 s). */
  shutdownSyncWaitMs?: number;
  /** Test seam: replaces syncIdle (e.g. a hung sync). */
  syncIdle?: () => Promise<void>;
}

export interface RunningServer {
  app: FastifyInstance;
  mode: 'normal' | 'recovery';
  /** Base URL to reach the server locally, e.g. http://127.0.0.1:8888. */
  url: string;
  services: AppServices;
  /** Null in recovery mode. */
  scheduler: Scheduler | null;
  /** Graceful stop: scheduler, wait for a running sync, close HTTP, close the DB. Idempotent. */
  close(): Promise<void>;
}

/**
 * Startup order: TLS material → open DB → checkCompat (before any migration).
 * - Incompatible (DB more than one release newer): recovery mode, no migration, no scheduler.
 * - DB newer but within its compat floor (one-release rollback): start normally without migrating (never downgrade).
 * - Otherwise migrate (backup first when upgrading an existing DB), then the full app.
 * Then listen, then start the scheduler and one sync shortly after boot.
 */
export async function startServer(config: Config, opts: StartOptions = {}): Promise<RunningServer> {
  const pkg = readPackage();
  const version = opts.version ?? pkg.version;
  const https = await loadTls(config);

  mkdirSync(config.dataDir, { recursive: true });
  const dbPath = join(config.dataDir, 'app.db');
  const backupDir = join(config.dataDir, 'backups');
  const migrationsDir = opts.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const appSchema = schemaVersionIn(migrationsDir);
  const db = openDb(dbPath);

  let scheduler: Scheduler | null = null;
  let reporter: ReturnType<typeof startReporter> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let app: FastifyInstance | undefined;
  try {
    const compat = checkCompat(db, appSchema);
    const mode: RunningServer['mode'] = compat.ok ? 'normal' : 'recovery';
    let migrateNote: string | null = null;
    if (compat.ok) {
      const current = dbSchemaVersion(db);
      if (current > appSchema) {
        migrateNote = `Database schema ${current} is newer than this app's (${appSchema}) but compatible; running without migrating`;
      } else {
        const r = migrate(db, { appVersion: version, backupDir, migrationsDir });
        if (r.from !== r.to) migrateNote = `Migrated database schema ${r.from} → ${r.to}${r.backupPath ? ` (backup: ${r.backupPath})` : ''}`;
      }
    }

    const settings = createSettings(db, {
      onChange: (k) => {
        if (k === 'syncIntervalMinutes') scheduler?.reschedule();
      },
    });
    const updateRepo = repoFromPackage(pkg);
    const services = createAppServices({
      db,
      secretKey: loadOrCreateKey(config.dataDir),
      settings,
      dbPath,
      backupDir,
      pcoBaseUrl: config.pcoBaseUrl,
      spotifyApiBaseUrl: config.spotifyApiBaseUrl,
      spotifyAccountsBaseUrl: config.spotifyAccountsBaseUrl,
      schemaTooNew: !compat.ok,
      ...(updateRepo ? { updateRepo } : {}),
      ...(opts.restartApp ? { restartApp: opts.restartApp } : {}),
    });

    const webDir = opts.webDir === undefined ? defaultWebDir() : opts.webDir;
    const builtApp = await buildApp({ config, version, services, mode, webDir, https, ...(opts.logStream ? { logStream: opts.logStream } : {}) });
    app = builtApp;
    if (!compat.ok) {
      builtApp.log.error(
        `Database schema ${compat.dbVersion} needs app schema ${compat.compatFloor} or newer (this app: ${appSchema}). ` +
          'Starting in recovery mode: restore a backup or run the newer version.',
      );
    }
    if (migrateNote) builtApp.log.info(migrateNote);
    if (!webDir) builtApp.log.info('No built web UI found; serving the API only');

    await builtApp.listen({ port: config.port, host: opts.host ?? '0.0.0.0' });
    const addr = builtApp.server.address() as AddressInfo;
    const host = !opts.host || opts.host === '0.0.0.0' || opts.host === '::' ? '127.0.0.1' : opts.host;
    const url = `${https ? 'https' : 'http'}://${host.includes(':') ? `[${host}]` : host}:${addr.port}`;

    if (mode === 'normal') {
      const runSync = opts.sync ?? syncAll;
      const onError = (err: unknown) => builtApp.log.error({ err }, 'Scheduled task failed');
      // Skip quietly until both accounts are connected; each run gets a fresh context (credentials may change).
      const guardedSync: NonNullable<SchedulerOptions['sync']> = async (_ctx, trigger, actor) => {
        if (!services.pcoConnected() || !services.spotifyConnected()) return undefined;
        return runSync(services.syncCtx(), trigger, actor);
      };
      // The scheduler's own context is only used for pruning the audit log.
      const pruneCtx = { db, settings, now: services.now } as unknown as SyncCtx;
      scheduler = startScheduler(pruneCtx, () => settings.get('syncIntervalMinutes'), { sync: guardedSync, onError });
      const sched = scheduler;
      const log = builtApp.log;
      reporter = startReporter({
        db,
        settings,
        config,
        version,
        dataDir: config.dataDir,
        log: { debug: (msg, meta) => log.debug(meta ?? {}, msg) },
      });
      const rep = reporter;
      services.beforeRestart.push(() => {
        sched.stop();
        rep.stop();
        if (initialTimer) clearTimeout(initialTimer);
      });
      initialTimer = setTimeout(() => {
        initialTimer = undefined;
        guardedSync(pruneCtx, 'schedule', SYSTEM).catch(onError);
      }, opts.initialSyncDelayMs ?? DEFAULT_INITIAL_SYNC_DELAY_MS);
      initialTimer.unref();
    }

    let closing: Promise<void> | null = null;
    const close = () =>
      (closing ??= (async () => {
        scheduler?.stop();
        reporter?.stop();
        if (initialTimer) clearTimeout(initialTimer);
        const waitMs = opts.shutdownSyncWaitMs ?? DEFAULT_SHUTDOWN_SYNC_WAIT_MS;
        let timer: NodeJS.Timeout | undefined;
        const timedOut = await Promise.race([
          (opts.syncIdle ?? syncIdle)().then(() => false),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), waitMs);
          }),
        ]);
        clearTimeout(timer);
        // replaceItems is retry-safe, so the next run repairs a sync cut short here.
        if (timedOut) builtApp.log.warn(`A sync was still running after ${Math.round(waitMs / 1000)}s; shutting down anyway`);
        await builtApp.close();
        if (db.$client.open) db.$client.close();
      })());

    return { app: builtApp, mode, url, services, scheduler, close };
  } catch (e) {
    scheduler?.stop();
    reporter?.stop();
    if (initialTimer) clearTimeout(initialTimer);
    await app?.close().catch(() => undefined);
    if (db.$client.open) db.$client.close();
    throw e;
  }
}

/** Process entry: start, then shut down gracefully on SIGTERM/SIGINT. */
async function main(): Promise<void> {
  const server = await startServer(loadConfig());
  const shutdown = (signal: string) => {
    server.app.log.info(`${signal} received; shutting down`);
    server.close().then(
      () => process.exit(0),
      (err: unknown) => {
        server.app.log.error({ err }, 'Shutdown failed');
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

const isEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isEntry) {
  main().catch((err: unknown) => {
    // Full error with stack and cause (e.g. a failed migration names its backup and how to roll back).
    console.error('Startup failed:', err);
    process.exit(1);
  });
}
