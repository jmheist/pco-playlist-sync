import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTestDb } from '../../helpers/db.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { auditLog } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import type { SyncCtx } from '../../../src/server/sync/runner.js';
import { startScheduler } from '../../../src/server/sync/scheduler.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let db: Db;
let ctx: SyncCtx;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-09T12:00:00Z') });
  db = makeTestDb().db;
  ctx = { db, settings: createSettings(db), now: () => new Date() } as unknown as SyncCtx;
});
afterEach(() => vi.useRealTimers());

const oldEntry = (id: string) =>
  db.insert(auditLog).values({ id, actorKind: 'system', action: 'sync.run', createdAt: new Date(Date.now() - 400 * DAY) }).run();
const auditIds = () => db.select().from(auditLog).all().map((r) => r.id);

describe('startScheduler', () => {
  it('runs syncAll("schedule") at the interval and re-reads the interval after each run', async () => {
    const sync = vi.fn(async () => undefined);
    let interval = 60;
    const s = startScheduler(ctx, () => interval, { sync });
    await vi.advanceTimersByTimeAsync(60 * MIN - 1);
    expect(sync).not.toHaveBeenCalled();
    interval = 15;
    await vi.advanceTimersByTimeAsync(1);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(ctx, 'schedule', { kind: 'system' });
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(sync).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('keeps scheduling after a failed run', async () => {
    const onError = vi.fn();
    const sync = vi.fn(async () => {
      throw new Error('boom');
    });
    const s = startScheduler(ctx, () => 15, { sync, onError });
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
    s.stop();
  });

  it('stop() cancels pending timers and an in-flight run does not reschedule', async () => {
    let finish!: () => void;
    const sync = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const s = startScheduler(ctx, () => 15, { sync });
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(sync).toHaveBeenCalledTimes(1);
    s.stop();
    finish();
    await vi.advanceTimersByTimeAsync(5 * DAY);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reschedule() restarts the wait with the current interval; nextRunAt() reports the pending run', async () => {
    const sync = vi.fn(async () => undefined);
    let interval = 60;
    const s = startScheduler(ctx, () => interval, { sync });
    expect(s.nextRunAt()?.getTime()).toBe(Date.now() + 60 * MIN);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    interval = 15;
    s.reschedule();
    expect(s.nextRunAt()?.getTime()).toBe(Date.now() + 15 * MIN);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(sync).toHaveBeenCalledTimes(1);
    s.stop();
    expect(s.nextRunAt()).toBeNull();
    s.reschedule(); // no-op once stopped
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reschedule() during a run does not start a second chain', async () => {
    let finish!: () => void;
    const sync = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const s = startScheduler(ctx, () => 15, { sync });
    await vi.advanceTimersByTimeAsync(15 * MIN);
    s.reschedule();
    expect(s.nextRunAt()).toBeNull();
    finish();
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(sync).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('prunes the audit log on start and then daily', async () => {
    oldEntry('a');
    const s = startScheduler(ctx, () => 60, { sync: async () => undefined });
    expect(auditIds()).toEqual([]);
    oldEntry('b');
    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(auditIds()).toEqual(['b']);
    await vi.advanceTimersByTimeAsync(1);
    expect(auditIds()).toEqual([]);
    s.stop();
  });
});
