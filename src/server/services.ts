import { basename, dirname, join } from 'node:path';
import { audit, type Actor } from './audit/audit.js';
import { createBackup, restoreBackup } from './backup/backup.js';
import { openDb, type Db } from './db/client.js';
import { openTrackStore } from './matching/trackStore.js';
import { createPcoClient, type PcoClient } from './pco/client.js';
import { createPcoHttp } from './pco/http.js';
import { createSecretStore, type SecretStore } from './secrets/crypto.js';
import { createSettings, type Settings } from './settings/settings.js';
import { createSpotifyAuth, type SpotifyAuth } from './spotify/auth.js';
import { createSpotifyClient, type SpotifyClient } from './spotify/client.js';
import { syncIdle, type SyncCtx } from './sync/runner.js';
import { updateFetch } from './updates/check.js';

/** What a restart should do first: replace the database with a backup (then the process exits). */
export interface RestartRequest {
  restoreFrom: string;
  actor: Actor;
}

export interface PcoCreds {
  appId: string;
  secret: string;
}

/** Thrown when a route needs Planning Center but no credentials are stored. */
export class PcoNotConnectedError extends Error {
  constructor() {
    super('Planning Center is not connected');
    this.name = 'PcoNotConnectedError';
  }
}

/** Everything the HTTP routes need. One instance per process (Spotify sign-in state lives in it). */
export interface AppServices {
  db: Db;
  settings: Settings;
  secrets: SecretStore;
  spotifyAuth: SpotifyAuth;
  spotify: SpotifyClient;
  /** A read-only PCO client for the given credentials (used to test new credentials before storing them). */
  pcoFor(creds: PcoCreds): PcoClient;
  /** A read-only PCO client built from the stored credentials. Throws PcoNotConnectedError if there are none. */
  pco(): PcoClient;
  pcoConnected(): boolean;
  /** True when a Spotify refresh token is stored (the account has been signed in). */
  spotifyConnected(): boolean;
  /** A fresh sync context (the stored track cache loaded into a per-run map, saved when the run ends). */
  syncCtx(): SyncCtx;
  now(): Date;
  /** fetch for the GitHub update check (the only outbound call that is not PCO/Spotify). */
  fetch: typeof fetch;
  /** GitHub "owner/name" for the update check (from package.json); null keeps the placeholder (no request). */
  updateRepo: string | null;
  /**
   * Restores the backup and exits so the container restarts on it (restoring a live DB in-process is unsafe).
   * Returns immediately; the work happens after the HTTP response has gone out. Tests inject a recorder.
   */
  restartApp(req: RestartRequest): void;
  /** True when the database was written by a newer app version (the app runs restricted; restore needs no confirm). */
  schemaTooNew: boolean;
  /** Set when a restore starts: /api answers 503 until the process exits. */
  restarting: boolean;
  /** Run before the DB is closed for a restore (T17 adds the scheduler's stop). */
  beforeRestart: (() => void)[];
}

export interface AppServicesOptions {
  db: Db;
  /** 32-byte key for the secret store (see loadOrCreateKey). */
  secretKey: Buffer;
  settings?: Settings;
  now?: () => Date;
  pcoBaseUrl?: string;
  spotifyApiBaseUrl?: string;
  spotifyAccountsBaseUrl?: string;
  updateRepo?: string | null;
  /** Path of the open database file (needed by the default restartApp). */
  dbPath?: string;
  /** Backups folder for the pre-restore safety backup (default: `backups/` beside dbPath). */
  backupDir?: string;
  fetch?: typeof fetch;
  restartApp?: (req: RestartRequest) => void;
  schemaTooNew?: boolean;
  /** Secret-store warnings (undecryptable secrets; names only). Default: console.warn. */
  warn?: (msg: string) => void;
}

const RESTART_DELAY_MS = 250;

export interface RestoreDeps {
  dbPath: string;
  /** Where the pre-restore safety backup goes (default: `backups/` beside the DB). */
  backupDir?: string;
  /** Stops background work (the scheduler) before the DB is closed. */
  beforeClose?: () => void;
  exit?: (code: number) => void;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

/** The DB's recorded schema and app version, for labelling the safety backup. */
export function versionsOf(db: Db): { schemaVersion: number; appVersion: string } {
  try {
    const r = db.$client.prepare('SELECT schema_version, app_version FROM schema_meta WHERE id = 1').get() as
      | { schema_version: number; app_version: string }
      | undefined;
    if (r) return { schemaVersion: r.schema_version, appVersion: r.app_version };
  } catch {
    // no schema_meta: label it unknown
  }
  return { schemaVersion: 0, appVersion: 'unknown' };
}

/**
 * Default restart, after the response has flushed:
 * 1. stop the scheduler and wait for any running sync;
 * 2. take a safety backup of the current DB (labelled "-pre-restore") — if that fails, nothing is replaced;
 * 3. close the DB and swap in the backup;
 * 4. record backup.restored in the restored DB (an older schema that can't take it only logs a warning);
 * 5. exit. Docker's restart policy brings the app back up on the restored DB.
 */
export function restoreAndExit(db: Db, deps: RestoreDeps, req: RestartRequest): void {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const log = deps.log ?? console;
  const backupDir = deps.backupDir ?? join(dirname(deps.dbPath), 'backups');
  setTimeout(() => {
    void (async () => {
      try {
        deps.beforeClose?.();
        await syncIdle();
        const v = versionsOf(db);
        const safety = createBackup(deps.dbPath, backupDir, { schemaVersion: v.schemaVersion, appVersion: `${v.appVersion}-pre-restore` });
        log.log(`Safety backup of the current database before restore: ${basename(safety)}`);
        db.$client.close();
        restoreBackup(deps.dbPath, req.restoreFrom);
      } catch (e) {
        log.error('Backup restore failed', e);
        return exit(1);
      }
      try {
        const restored = openDb(deps.dbPath);
        try {
          audit(restored, { actor: req.actor, action: 'backup.restored', targetType: 'backup', targetId: basename(req.restoreFrom) });
        } finally {
          restored.$client.close();
        }
      } catch (e) {
        log.warn('Restored, but could not record backup.restored in the restored database', e);
      }
      log.log(`Restored ${basename(req.restoreFrom)}; restarting`);
      exit(0);
    })();
  }, RESTART_DELAY_MS);
}

export function createAppServices(opts: AppServicesOptions): AppServices {
  const { db } = opts;
  const now = opts.now ?? (() => new Date());
  const settings = opts.settings ?? createSettings(db);
  const secrets = createSecretStore(db, opts.secretKey, opts.warn ? { warn: opts.warn } : {});
  const spotifyAuth = createSpotifyAuth({
    db,
    secrets,
    settings,
    now,
    ...(opts.spotifyApiBaseUrl ? { apiBaseUrl: opts.spotifyApiBaseUrl } : {}),
    ...(opts.spotifyAccountsBaseUrl ? { accountsBaseUrl: opts.spotifyAccountsBaseUrl } : {}),
  });
  const spotify = createSpotifyClient({
    getAccessToken: () => spotifyAuth.getAccessToken(),
    forceRefresh: () => spotifyAuth.forceRefresh(),
    onRateLimit: (ms) => (opts.warn ?? console.warn)(`Spotify is rate limiting; pausing Spotify requests for ${Math.round(ms / 1000)} s`),
    ...(opts.spotifyApiBaseUrl ? { apiBaseUrl: opts.spotifyApiBaseUrl } : {}),
  });

  const pcoFor = (creds: PcoCreds): PcoClient =>
    createPcoClient(createPcoHttp(creds, opts.pcoBaseUrl ? { baseUrl: opts.pcoBaseUrl } : {}));

  const storedCreds = (): PcoCreds | null => {
    const appId = secrets.get('pco.appId');
    const secret = secrets.get('pco.secret');
    return appId && secret ? { appId, secret } : null;
  };

  const pco = (): PcoClient => {
    const creds = storedCreds();
    if (!creds) throw new PcoNotConnectedError();
    return pcoFor(creds);
  };

  const services: AppServices = {
    db,
    settings,
    secrets,
    spotifyAuth,
    spotify,
    pcoFor,
    pco,
    pcoConnected: () => storedCreds() !== null,
    spotifyConnected: () => secrets.get('spotify.refreshToken') !== null,
    syncCtx: () => {
      const store = openTrackStore(db, settings, now);
      return { db, spotify, settings, trackCache: store.cache, saveTracks: store.save, log: opts.warn ?? console.warn, pco: pco(), now };
    },
    now,
    fetch: opts.fetch ?? updateFetch,
    updateRepo: opts.updateRepo ?? null,
    restartApp:
      opts.restartApp ??
      ((req) => {
        if (!opts.dbPath) throw new Error('restartApp needs dbPath');
        restoreAndExit(
          db,
          {
            dbPath: opts.dbPath,
            ...(opts.backupDir ? { backupDir: opts.backupDir } : {}),
            beforeClose: () => {
              for (const fn of services.beforeRestart) fn();
            },
          },
          req,
        );
      }),
    schemaTooNew: opts.schemaTooNew ?? false,
    restarting: false,
    beforeRestart: [],
  };
  return services;
}
