import { and, desc, eq, gte, lt, lte, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import type { AuditAction } from '../../shared/types.js';

export type Actor =
  | { kind: 'user'; userId: string }
  | { kind: 'system' }
  | { kind: 'api_key'; keyId: string };

export { AUDIT_ACTIONS, type AuditAction } from '../../shared/types.js';

export interface AuditInput {
  actor: Actor;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  before?: unknown;
  after?: unknown;
}

export interface AuditEntry {
  id: string;
  actor: Actor;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

export interface AuditQuery {
  action?: string;
  actorUserId?: string;
  targetId?: string;
  text?: string;
  from?: Date;
  to?: Date;
  limit: number;
  cursor?: string;
}

const DAY_MS = 86_400_000;
const EXPORT_PAGE = 500;

function toJson(v: unknown): string | null {
  return v === undefined ? null : JSON.stringify(v);
}

export function audit(db: Db, entry: AuditInput): void {
  const { actor } = entry;
  db.insert(auditLog)
    .values({
      id: crypto.randomUUID(),
      actorKind: actor.kind,
      actorId: actor.kind === 'user' ? actor.userId : actor.kind === 'api_key' ? actor.keyId : null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      beforeJson: toJson(entry.before),
      afterJson: toJson(entry.after),
      createdAt: new Date(), // explicit so ms precision is kept (the column default is whole seconds)
    })
    .run();
}

type Row = typeof auditLog.$inferSelect;

function toEntry(r: Row): AuditEntry {
  const actor: Actor =
    r.actorKind === 'user'
      ? { kind: 'user', userId: r.actorId ?? '' }
      : r.actorKind === 'api_key'
        ? { kind: 'api_key', keyId: r.actorId ?? '' }
        : { kind: 'system' };
  return {
    id: r.id,
    actor,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    before: r.beforeJson === null ? null : (JSON.parse(r.beforeJson) as unknown),
    after: r.afterJson === null ? null : (JSON.parse(r.afterJson) as unknown),
    createdAt: r.createdAt,
  };
}

function encodeCursor(r: Row): string {
  return Buffer.from(`${r.createdAt.getTime()}:${r.id}`).toString('base64url');
}

function decodeCursor(c: string): { ms: number; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(c)) return null;
  const s = Buffer.from(c, 'base64url').toString();
  const i = s.indexOf(':');
  const head = s.slice(0, i);
  const ms = Number(head);
  const id = s.slice(i + 1);
  return i > 0 && /^\d+$/.test(head) && Number.isFinite(ms) && id.length > 0 ? { ms, id } : null;
}

/** True if `c` is a cursor queryAudit produced (well-formed; it may point past the last entry). */
export function isValidAuditCursor(c: string): boolean {
  return decodeCursor(c) !== null;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function filters(q: Omit<AuditQuery, 'limit' | 'cursor'>): SQL[] {
  const w: SQL[] = [];
  if (q.action) w.push(eq(auditLog.action, q.action));
  if (q.actorUserId) w.push(and(eq(auditLog.actorKind, 'user'), eq(auditLog.actorId, q.actorUserId))!);
  if (q.targetId) w.push(eq(auditLog.targetId, q.targetId));
  if (q.from) w.push(gte(auditLog.createdAt, q.from));
  if (q.to) w.push(lte(auditLog.createdAt, q.to));
  if (q.text) {
    const p = `%${escapeLike(q.text)}%`;
    const lk = (col: AnyColumn) => sql`${col} LIKE ${p} ESCAPE '\\'`;
    w.push(
      or(
        lk(auditLog.action),
        lk(auditLog.targetType),
        lk(auditLog.targetId),
        lk(auditLog.actorId),
        lk(auditLog.beforeJson),
        lk(auditLog.afterJson),
      )!,
    );
  }
  return w;
}

export function queryAudit(db: Db, q: AuditQuery): { items: AuditEntry[]; nextCursor: string | null } {
  const w = filters(q);
  const cur = q.cursor ? decodeCursor(q.cursor) : null;
  if (cur) {
    w.push(
      or(
        lt(auditLog.createdAt, new Date(cur.ms)),
        and(eq(auditLog.createdAt, new Date(cur.ms)), lt(auditLog.id, cur.id)),
      )!,
    );
  }
  const limit = Math.max(1, Math.floor(q.limit));
  const rows = db
    .select()
    .from(auditLog)
    .where(w.length ? and(...w) : undefined)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  return {
    items: page.map(toEntry),
    nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null,
  };
}

function csvCell(v: string): string {
  // Leading = + - @ (or a tab / carriage return, which some spreadsheets skip before one) would be run as a
  // formula; audit values can be attacker-supplied.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) || safe !== v ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** All entries matching the filters (limit/cursor ignored), newest first, RFC 4180 CRLF rows. */
export function exportAuditCsv(db: Db, q: Omit<AuditQuery, 'limit' | 'cursor'>): string {
  const lines = ['id,created_at,actor_kind,actor_id,action,target_type,target_id,before,after'];
  let cursor: string | undefined;
  do {
    const page = queryAudit(db, { ...q, limit: EXPORT_PAGE, cursor });
    for (const e of page.items) {
      const actorId = e.actor.kind === 'user' ? e.actor.userId : e.actor.kind === 'api_key' ? e.actor.keyId : '';
      lines.push(
        [
          e.id,
          e.createdAt.toISOString(),
          e.actor.kind,
          actorId,
          e.action,
          e.targetType ?? '',
          e.targetId ?? '',
          e.before === null ? '' : JSON.stringify(e.before),
          e.after === null ? '' : JSON.stringify(e.after),
        ]
          .map(csvCell)
          .join(','),
      );
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return lines.join('\r\n') + '\r\n';
}

/** Deletes entries older than the retention window; returns the number removed. */
export function pruneAudit(db: Db, retentionDays: number, now: Date): number {
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  return db.delete(auditLog).where(lt(auditLog.createdAt, cutoff)).run().changes;
}
