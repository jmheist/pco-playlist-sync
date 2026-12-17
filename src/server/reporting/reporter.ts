import { existsSync } from 'node:fs';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { Settings } from '../settings/settings.js';
import { collectReport } from './collect.js';
import { loadOrCreateInstallId } from './installId.js';
import { reportFetch, sendReport } from './send.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const FIRST_DELAY_MS = 10 * MINUTE;
const INTERVAL_MS = 24 * HOUR;
const JITTER_MS = HOUR;
const MIN_GAP_MS = 20 * HOUR;
const SYSTEM = { kind: 'system' } as const;

/** docker when /.dockerenv exists, else node. */
export const detectRuntime = (): 'docker' | 'node' => (existsSync('/.dockerenv') ? 'docker' : 'node');

/** Whether a report may go out now. Everything below must hold; the 20 h gap keeps retries and restarts from double-sending. */
export function shouldSend(s: {
  setupComplete: boolean;
  enabled: boolean;
  noticeSeen: boolean;
  forcedOff: boolean;
  url: string;
  lastSentAt: number | null;
  now: number;
}): boolean {
  return (
    s.setupComplete &&
    s.enabled &&
    s.noticeSeen &&
    !s.forcedOff &&
    s.url !== '' &&
    (s.lastSentAt === null || s.now - s.lastSentAt >= MIN_GAP_MS)
  );
}

export interface ReporterOptions {
  db: Db;
  settings: Settings;
  config: Config;
  version: string;
  dataDir: string;
  now?: () => Date;
  random?: () => number;
  fetchImpl?: typeof fetch;
  /** Test seam (default: docker when /.dockerenv exists, else node). */
  runtime?: 'docker' | 'node';
  log?: { debug(msg: string, meta?: object): void };
}

/**
 * The daily usage report: first attempt 10 minutes after start (plus up to an hour of jitter), then every 24 h
 * (plus jitter). One attempt per slot; a failure is logged at debug (never the body) and waits for the next slot.
 */
export function startReporter(o: ReporterOptions): { stop(): void; runNow(): Promise<void> } {
  const now = o.now ?? (() => new Date());
  const random = o.random ?? Math.random;
  const fetchImpl = o.fetchImpl ?? reportFetch;
  const log = o.log ?? { debug: () => undefined };
  const runtime = o.runtime ?? detectRuntime();

  const runNow = async (): Promise<void> => {
    try {
      const at = now();
      const lastSentAt = o.settings.get('reportingLastReport')?.sentAt ?? null;
      const allowed = shouldSend({
        setupComplete: o.settings.get('setupComplete'),
        enabled: o.settings.get('reportingEnabled'),
        noticeSeen: o.settings.get('reportingNoticeSeen'),
        forcedOff: o.config.reportingForcedOff,
        url: o.config.reportingUrl,
        lastSentAt,
        now: at.getTime(),
      });
      if (!allowed) return;
      const report = collectReport(o.db, o.settings, {
        installId: loadOrCreateInstallId(o.dataDir),
        appVersion: o.version,
        runtime,
        arch: process.arch,
        now: at,
        lastSentAt,
      });
      const ok = await sendReport(o.config.reportingUrl, report, fetchImpl);
      if (!ok) {
        log.debug('Usage report not sent', { reason: 'rejected or unreachable' });
        return;
      }
      o.settings.set('reportingLastReport', { sentAt: at.getTime(), body: JSON.stringify(report) }, SYSTEM, {
        action: 'reporting.sent',
        targetType: 'reporting',
      });
    } catch (e) {
      try {
        log.debug('Usage report not sent', { error: e instanceof Error ? e.name : 'unknown' });
      } catch {
        // Logging must never make a send attempt reject.
      }
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const schedule = (base: number) => {
    timer = setTimeout(() => {
      void runNow()
        .catch(() => {})
        .finally(() => {
          if (!stopped) schedule(INTERVAL_MS);
        });
    }, base + random() * JITTER_MS);
    timer.unref();
  };
  schedule(FIRST_DELAY_MS);

  return {
    runNow,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
