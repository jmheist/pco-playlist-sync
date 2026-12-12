import { describe, expect, it, vi } from 'vitest';
import { queryAudit } from '../../src/server/audit/audit.js';
import { settings as settingsTable } from '../../src/server/db/schema.js';
import { createSettings } from '../../src/server/settings/settings.js';
import { makeTestDb } from '../helpers/db.js';

const actor = { kind: 'user', userId: 'u1' } as const;

describe('settings', () => {
  it('returns defaults', () => {
    const s = createSettings(makeTestDb().db);
    expect(s.get('syncIntervalMinutes')).toBe(60);
    expect(s.get('matchThreshold')).toBe(0.75);
    expect(s.get('closeCallMargin')).toBe(0.05);
    expect(s.get('logRetentionDays')).toBe(365);
    expect(s.get('orgTimeZone')).toBe('UTC');
    expect(s.get('setupComplete')).toBe(false);
    expect(s.get('skipWords')).toEqual([]);
  });

  it('persists values across instances', () => {
    const { db } = makeTestDb();
    createSettings(db).set('syncIntervalMinutes', 30, actor);
    createSettings(db).set('orgTimeZone', 'America/Chicago', actor);
    createSettings(db).set('setupComplete', true, actor);
    const s = createSettings(db);
    expect(s.get('syncIntervalMinutes')).toBe(30);
    expect(s.get('orgTimeZone')).toBe('America/Chicago');
    expect(s.get('setupComplete')).toBe(true);
  });

  it('audits before/after with the key as target', () => {
    const { db } = makeTestDb();
    const s = createSettings(db);
    s.set('matchThreshold', 0.8, actor);
    s.set('matchThreshold', 0.9, actor);
    const items = queryAudit(db, { limit: 5 }).items; // same-ms order is not guaranteed
    expect(items.find((x) => x.after === 0.9)).toMatchObject({ before: 0.8 });
    const e = items.find((x) => x.after === 0.8);
    expect(e).toMatchObject({
      actor,
      action: 'settings.changed',
      targetType: 'setting',
      targetId: 'matchThreshold',
      before: null, // nothing stored yet
      after: 0.8,
    });
  });

  it.each([
    ['syncIntervalMinutes', 14],
    ['syncIntervalMinutes', 1441],
    ['syncIntervalMinutes', 30.5],
    ['matchThreshold', -0.1],
    ['matchThreshold', 1.1],
    ['closeCallMargin', 2],
    ['logRetentionDays', 0],
    ['logRetentionDays', 3651],
    ['logRetentionDays', 1.5],
    ['orgTimeZone', 'Not/AZone'],
    ['orgTimeZone', ''],
    ['setupComplete', 'yes'],
  ] as const)('rejects invalid %s = %s and writes nothing', (k, v) => {
    const { db } = makeTestDb();
    const s = createSettings(db);
    expect(() => s.set(k, v as never, actor)).toThrow();
    expect(db.select().from(settingsTable).all()).toHaveLength(0);
    expect(queryAudit(db, { limit: 5 }).items).toHaveLength(0);
  });

  it('calls onChange with the key after a value is stored, not when validation fails', () => {
    const onChange = vi.fn();
    const s = createSettings(makeTestDb().db, { onChange });
    s.set('syncIntervalMinutes', 30, actor);
    expect(onChange).toHaveBeenCalledWith('syncIntervalMinutes');
    expect(() => s.set('syncIntervalMinutes', 1, actor)).toThrow();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('accepts boundary values', () => {
    const s = createSettings(makeTestDb().db);
    s.set('syncIntervalMinutes', 15, actor);
    s.set('syncIntervalMinutes', 1440, actor);
    s.set('matchThreshold', 0, actor);
    s.set('closeCallMargin', 1, actor);
    s.set('logRetentionDays', 3650, actor);
    expect(s.get('syncIntervalMinutes')).toBe(1440);
  });

  it('falls back to the default with a key-only warning when a stored value is invalid', () => {
    const { db } = makeTestDb();
    db.insert(settingsTable).values({ key: 'syncIntervalMinutes', valueJson: '5' }).run();
    const warn = vi.fn();
    const s = createSettings(db, { warn });
    expect(s.get('syncIntervalMinutes')).toBe(60);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toEqual({ key: 'syncIntervalMinutes' });
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain('"5"');
  });

  it('warns on unparseable JSON and audits the raw stored value as before', () => {
    const { db } = makeTestDb();
    db.insert(settingsTable).values({ key: 'orgTimeZone', valueJson: '{oops' }).run();
    db.insert(settingsTable).values({ key: 'logRetentionDays', valueJson: '5000' }).run();
    const warn = vi.fn();
    const s = createSettings(db, { warn });
    expect(s.get('orgTimeZone')).toBe('UTC');
    expect(warn).toHaveBeenCalledWith(expect.any(String), { key: 'orgTimeZone' });
    s.set('orgTimeZone', 'America/Chicago', actor);
    s.set('logRetentionDays', 30, actor);
    s.set('matchThreshold', 0.9, actor);
    const items = queryAudit(db, { limit: 10 }).items;
    const before = (id: string) => items.find((e) => e.targetId === id)!.before;
    expect(before('orgTimeZone')).toBe('{oops');
    expect(before('logRetentionDays')).toBe(5000);
    expect(before('matchThreshold')).toBeNull();
  });
});

describe('settings: theme keys and auditAs', () => {
  it('defaults themeId and customThemes', () => {
    const s = createSettings(makeTestDb().db);
    expect(s.get('themeId')).toBe('default');
    expect(s.get('customThemes')).toEqual([]);
  });

  it('auditAs writes that audit row instead of settings.changed', () => {
    const { db } = makeTestDb();
    createSettings(db).set('themeId', 'x', actor, {
      action: 'theme.changed',
      targetType: 'theme',
      targetId: 'x',
      before: { id: 'default' },
      after: { id: 'x' },
    });
    expect(queryAudit(db, { action: 'theme.changed', limit: 5 }).items).toHaveLength(1);
    expect(queryAudit(db, { action: 'settings.changed', limit: 5 }).items).toHaveLength(0);
  });
});
