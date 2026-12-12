import { pruneAudit } from '../audit/audit.js';
import type { Actor } from '../audit/audit.js';
import { syncAll, type SyncCtx, type SyncTrigger } from './runner.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SYSTEM: Actor = { kind: 'system' };

export interface SchedulerOptions {
  /** Test seam; defaults to syncAll. */
  sync?: (ctx: SyncCtx, trigger: SyncTrigger, actor: Actor) => Promise<unknown>;
  /** Called when a scheduled sync or prune throws; defaults to console.error. */
  onError?: (err: unknown) => void;
}

export interface Scheduler {
  stop(): void;
  /** Restart the wait for the next run with the current interval (call when the interval setting changes). */
  reschedule(): void;
  /** When the next scheduled run is due; null while a run is in progress or after stop(). */
  nextRunAt(): Date | null;
}

/**
 * Runs syncAll('schedule') every `getIntervalMinutes()` minutes (re-read after each run and on reschedule(); a
 * setTimeout chain, so runs never overlap) and prunes the audit log on start and daily.
 */
export function startScheduler(
  ctx: SyncCtx,
  getIntervalMinutes: () => number,
  opts: SchedulerOptions = {},
): Scheduler {
  const sync = opts.sync ?? syncAll;
  const onError = opts.onError ?? ((err: unknown) => console.error('Scheduled task failed', err));
  let stopped = false;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let pruneTimer: ReturnType<typeof setTimeout> | undefined;
  let dueAt: number | null = null;

  const scheduleSync = () => {
    if (stopped) return;
    const ms = Math.max(1, getIntervalMinutes()) * MINUTE_MS;
    dueAt = Date.now() + ms;
    syncTimer = setTimeout(() => void tick(), ms);
  };

  const tick = async () => {
    syncTimer = undefined;
    dueAt = null;
    try {
      await sync(ctx, 'schedule', SYSTEM);
    } catch (err) {
      onError(err);
    } finally {
      scheduleSync();
    }
  };

  const prune = () => {
    pruneTimer = undefined;
    try {
      pruneAudit(ctx.db, ctx.settings.get('logRetentionDays'), ctx.now());
    } catch (err) {
      onError(err);
    }
    if (!stopped) pruneTimer = setTimeout(prune, DAY_MS);
  };

  prune();
  scheduleSync();

  return {
    stop() {
      stopped = true;
      if (syncTimer) clearTimeout(syncTimer);
      if (pruneTimer) clearTimeout(pruneTimer);
      syncTimer = pruneTimer = undefined;
      dueAt = null;
    },
    reschedule() {
      // While a run is in progress (no pending timer) its finally re-reads the interval anyway.
      if (stopped || !syncTimer) return;
      clearTimeout(syncTimer);
      syncTimer = undefined;
      scheduleSync();
    },
    nextRunAt: () => (dueAt === null ? null : new Date(dueAt)),
  };
}
