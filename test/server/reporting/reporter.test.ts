import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { loadConfig, type Config } from '../../../src/server/config.js';
import { startReporter, shouldSend } from '../../../src/server/reporting/reporter.js';
import { sendReport } from '../../../src/server/reporting/send.js';
import type { ReportV1 } from '../../../src/shared/report.js';
import { syncRuns } from '../../../src/server/db/schema.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { makeTempDir, makeTestDb } from '../../helpers/db.js';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-16T12:00:00Z');
const SYSTEM = { kind: 'system' } as const;

const base = { setupComplete: true, enabled: true, noticeSeen: true, forcedOff: false, url: 'https://r.example', lastSentAt: null, now: NOW.getTime() };

describe('shouldSend', () => {
  it.each([
    ['setup is not complete', { setupComplete: false }],
    ['reporting is off', { enabled: false }],
    ['the notice has not been seen', { noticeSeen: false }],
    ['it is forced off', { forcedOff: true }],
    ['the URL is empty', { url: '' }],
    ['the last send was 19 h ago', { lastSentAt: NOW.getTime() - 19 * HOUR }],
  ])('is false when %s', (_n, over) => {
    expect(shouldSend({ ...base, ...over })).toBe(false);
  });

  it('is true when allowed and never sent, or last sent 21 h ago', () => {
    expect(shouldSend(base)).toBe(true);
    expect(shouldSend({ ...base, lastSentAt: NOW.getTime() - 21 * HOUR })).toBe(true);
  });
});

function setup(over: { config?: Partial<Config>; allowed?: boolean } = {}) {
  const { db } = makeTestDb();
  const { dir } = makeTempDir();
  const settings = createSettings(db);
  if (over.allowed !== false) {
    settings.set('setupComplete', true, SYSTEM);
    settings.set('reportingNoticeSeen', true, SYSTEM);
  }
  const config = { ...loadConfig({ DATA_DIR: dir }), reportingUrl: 'https://r.example', ...over.config };
  return { db, dir, settings, config };
}

describe('startReporter.runNow', () => {
  it('posts the report once and stores what was sent, with one audit row that omits the body', async () => {
    const { db, dir, settings, config } = setup();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const r = startReporter({ db, settings, config, version: '1.2.3', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node' });
    await r.runNow();
    r.stop();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://r.example/v1/report');
    expect(init.method).toBe('POST');
    const sent = JSON.parse(init.body as string) as ReportV1;
    expect(sent.schema).toBe(1);
    expect(sent.installId).toBe(readFileSync(join(dir, 'install-id'), 'utf8').trim());
    expect(sent.appVersion).toBe('1.2.3');

    const last = settings.get('reportingLastReport');
    expect(last).toEqual({ sentAt: NOW.getTime(), body: init.body });

    const rows = queryAudit(db, { action: 'reporting.sent', limit: 10 }).items;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(sent.installId);
    expect(JSON.stringify(rows[0])).not.toContain(init.body as string);
  });

  it('sends nothing when not allowed', async () => {
    const { db, dir, settings, config } = setup({ allowed: false });
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node' });
    await r.runNow();
    r.stop();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'install-id'))).toBe(false);
  });

  it('sends nothing when the owner turned reporting off', async () => {
    const { db, dir, settings, config } = setup();
    settings.set('reportingEnabled', false, SYSTEM);
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node' });
    await r.runNow();
    r.stop();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('runNow never rejects, even when the logger throws', async () => {
    const { db, dir, settings, config } = setup();
    const debug = vi.fn(() => {
      throw new Error('logger down');
    });
    const fetchImpl = vi.fn(() => Promise.reject(new Error('boom')));
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node', log: { debug } });
    await expect(r.runNow()).resolves.toBeUndefined();
    r.stop();
    expect(debug).toHaveBeenCalled();
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('boom'))],
    ['returns 400', async () => new Response('no', { status: 400 })],
  ])('does not throw or record a send when fetch %s, and tries only once', async (_n, impl) => {
    const { db, dir, settings, config } = setup();
    const fetchImpl = vi.fn(impl);
    const debug = vi.fn();
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node', log: { debug } });
    await expect(r.runNow()).resolves.toBeUndefined();
    r.stop();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(settings.get('reportingLastReport')).toBeNull();
    expect(queryAudit(db, { action: 'reporting.sent', limit: 10 }).items).toHaveLength(0);
    expect(debug).toHaveBeenCalledWith('Usage report not sent', expect.any(Object));
    expect(JSON.stringify(debug.mock.calls)).not.toContain('boom');
  });

  it('counts the period from the last send', async () => {
    const { db, dir, settings, config } = setup();
    settings.set('reportingLastReport', { sentAt: NOW.getTime() - 30 * HOUR, body: '{}' }, SYSTEM);
    const ago = (h: number) => new Date(NOW.getTime() - h * HOUR);
    db.insert(syncRuns).values([
      { id: 'before', trigger: 'schedule', status: 'ok', startedAt: ago(40), finishedAt: ago(40) },
      { id: 'after', trigger: 'schedule', status: 'ok', startedAt: ago(10), finishedAt: ago(10) },
    ]).run();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, now: () => NOW, random: () => 0, fetchImpl, runtime: 'node' });
    await r.runNow();
    r.stop();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const sent = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as ReportV1;
    expect(sent.syncs.runs).toBe(1);
  });
});

describe('startReporter timer', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW }));
  afterEach(() => vi.useRealTimers());

  it('first sends at 10 minutes, then every 24 hours', async () => {
    const { db, dir, settings, config } = setup();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const r = startReporter({ db, settings, config, version: '1', dataDir: dir, random: () => 0, fetchImpl, runtime: 'node' });
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(fetchImpl).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    r.stop();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('sendReport', () => {
  const body = { schema: 1 } as unknown as ReportV1;
  it('is true only on 2xx and never throws', async () => {
    expect(await sendReport('https://r.example', body, async () => new Response(null, { status: 204 }))).toBe(true);
    expect(await sendReport('https://r.example', body, async () => new Response('', { status: 429 }))).toBe(false);
    expect(await sendReport('https://r.example', body, async () => { throw new Error('x'); })).toBe(false);
  });
});
