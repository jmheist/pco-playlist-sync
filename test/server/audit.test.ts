import { describe, expect, it } from 'vitest';
import { auditLog } from '../../src/server/db/schema.js';
import { audit, exportAuditCsv, pruneAudit, queryAudit } from '../../src/server/audit/audit.js';
import { makeTestDb } from '../helpers/db.js';

const sys = { kind: 'system' } as const;

describe('audit', () => {
  it('writes and reads back an entry with before/after JSON', () => {
    const { db } = makeTestDb();
    audit(db, {
      actor: { kind: 'user', userId: 'u1' },
      action: 'settings.changed',
      targetType: 'setting',
      targetId: 'sync_interval',
      before: { minutes: 60 },
      after: { minutes: 30 },
    });
    const { items, nextCursor } = queryAudit(db, { limit: 10 });
    expect(nextCursor).toBeNull();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      actor: { kind: 'user', userId: 'u1' },
      action: 'settings.changed',
      targetType: 'setting',
      targetId: 'sync_interval',
      before: { minutes: 60 },
      after: { minutes: 30 },
    });
    expect(items[0]!.createdAt).toBeInstanceOf(Date);
  });

  it('round-trips system and api_key actors and omitted fields', () => {
    const { db } = makeTestDb();
    audit(db, { actor: sys, action: 'sync.run' });
    audit(db, { actor: { kind: 'api_key', keyId: 'k1' }, action: 'sync.run' });
    const { items } = queryAudit(db, { limit: 10 });
    expect(items.map((i) => i.actor).sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { kind: 'api_key', keyId: 'k1' },
      { kind: 'system' },
    ]);
    expect(items[0]!.before).toBeNull();
    expect(items[0]!.targetId).toBeNull();
  });

  it('filters by action, actor, target, text and date range', () => {
    const { db } = makeTestDb();
    audit(db, { actor: { kind: 'user', userId: 'u1' }, action: 'mapping.created', targetId: 'm1', after: { name: 'Sunday Setlist' } });
    audit(db, { actor: { kind: 'user', userId: 'u2' }, action: 'mapping.deleted', targetId: 'm2', before: { name: '100% Songbook' } });
    audit(db, { actor: sys, action: 'sync.run' });
    const actions = (q: Parameters<typeof queryAudit>[1]) => queryAudit(db, q).items.map((i) => i.action).sort();
    expect(actions({ limit: 10, action: 'mapping.created' })).toEqual(['mapping.created']);
    expect(actions({ limit: 10, actorUserId: 'u2' })).toEqual(['mapping.deleted']);
    expect(actions({ limit: 10, targetId: 'm1' })).toEqual(['mapping.created']);
    expect(actions({ limit: 10, text: 'sunday' })).toEqual(['mapping.created']);
    expect(actions({ limit: 10, text: '100%' })).toEqual(['mapping.deleted']);
    expect(actions({ limit: 10, text: '%' })).toEqual(['mapping.deleted']);
    expect(actions({ limit: 10, text: 'mapping' })).toEqual(['mapping.created', 'mapping.deleted']);
    expect(actions({ limit: 10, from: new Date(Date.now() + 60_000) })).toEqual([]);
    expect(actions({ limit: 10, to: new Date(Date.now() - 60_000) })).toEqual([]);
    expect(actions({ limit: 10, from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) })).toHaveLength(3);
  });

  it('pages newest first with a stable order, including identical timestamps', () => {
    const { db } = makeTestDb();
    const t = new Date('2026-01-01T00:00:00Z');
    const rows = Array.from({ length: 7 }, (_, i) => ({
      id: `id-${i}`,
      actorKind: 'system' as const,
      action: 'sync.run',
      // pairs share a timestamp to exercise the id tiebreak
      createdAt: new Date(t.getTime() + Math.floor(i / 2) * 1000),
    }));
    db.insert(auditLog).values(rows).run();
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = queryAudit(db, { limit: 3, cursor });
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(['id-6', 'id-5', 'id-4', 'id-3', 'id-2', 'id-1', 'id-0']);
  });

  it('exports CSV with a header, escaping commas, quotes and newlines', () => {
    const { db } = makeTestDb();
    audit(db, { actor: { kind: 'user', userId: 'u1' }, action: 'mapping.updated', targetId: 'a,b', after: { note: 'say "hi", ok' } });
    const lines = exportAuditCsv(db, {}).split('\r\n');
    expect(lines[0]).toBe('id,created_at,actor_kind,actor_id,action,target_type,target_id,before,after');
    expect(lines[1]).toContain(',user,u1,mapping.updated,,"a,b",,');
    expect(lines[1]).toContain('"{""note"":""say \\""hi\\"", ok""}"');
  });

  it('exports every matching row, not just one page', () => {
    const { db } = makeTestDb();
    for (let i = 0; i < 1200; i++) audit(db, { actor: sys, action: 'sync.run' });
    const rows = exportAuditCsv(db, {}).trimEnd().split('\r\n');
    expect(rows).toHaveLength(1201);
  });

  it('neutralises spreadsheet formulas in CSV cells', () => {
    const { db } = makeTestDb();
    audit(db, { actor: sys, action: 'auth.login_failed', targetId: '=HYPERLINK("x")' });
    expect(exportAuditCsv(db, {})).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
  });

  it('neutralises cells that start with a tab or carriage return (also formula triggers)', () => {
    const { db } = makeTestDb();
    audit(db, { actor: sys, action: 'auth.login_failed', targetId: '\t=1+1' });
    audit(db, { actor: sys, action: 'auth.login_failed', targetType: '\r=2+2' });
    const csv = exportAuditCsv(db, {});
    expect(csv).toContain('"\'\t=1+1"');
    expect(csv).toContain('"\'\r=2+2"');
  });

  it('prunes only entries older than the retention window', () => {
    const { db } = makeTestDb();
    const now = new Date('2026-12-11T00:00:00Z');
    const day = 86_400_000;
    db.insert(auditLog)
      .values([
        { id: 'old', actorKind: 'system', action: 'sync.run', createdAt: new Date(now.getTime() - 366 * day) },
        { id: 'edge', actorKind: 'system', action: 'sync.run', createdAt: new Date(now.getTime() - 365 * day) },
        { id: 'new', actorKind: 'system', action: 'sync.run', createdAt: new Date(now.getTime() - 10 * day) },
      ])
      .run();
    expect(pruneAudit(db, 365, now)).toBe(1);
    expect(queryAudit(db, { limit: 10 }).items.map((i) => i.id).sort()).toEqual(['edge', 'new']);
  });
});
