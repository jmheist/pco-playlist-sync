import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { SkipInput } from '../../shared/planSkip.js';
import type { Settings } from '../settings/settings.js';
import { mappingSkip, type mappings } from '../db/schema.js';

type MappingRow = typeof mappings.$inferSelect;

function parseStrings(json: string | null): string[] | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
  } catch {
    return null;
  }
}

/**
 * The plans a plan playlist follows, in order. A list that does not contain planId is stale (e.g. after a rollback
 * to a release that only wrote planId), so planId wins.
 */
export function planIdsOf(m: Pick<MappingRow, 'type' | 'planId' | 'planIdsJson'>): string[] {
  if (m.type !== 'plan') return [];
  const list = parseStrings(m.planIdsJson);
  if (list && m.planId && list.includes(m.planId)) return list;
  return m.planId ? [m.planId] : [];
}

/** The playlist's own skip words (not the global ones). */
export function skipWordsOf(m: Pick<MappingRow, 'skipWordsJson'>): string[] {
  return parseStrings(m.skipWordsJson) ?? [];
}

export function skippedPlanIdsOf(db: Db, mappingId: string): Set<string> {
  const rows = db.select({ planId: mappingSkip.planId }).from(mappingSkip).where(eq(mappingSkip.mappingId, mappingId)).all();
  return new Set(rows.map((r) => r.planId));
}

/** Everything that decides which of a playlist's plans are skipped, read fresh for each sync. */
export function skipInputFor(ctx: { db: Db; settings: Settings }, m: MappingRow): SkipInput {
  return {
    skippedPlanIds: skippedPlanIdsOf(ctx.db, m.id),
    playlistWords: skipWordsOf(m),
    globalWords: ctx.settings.get('skipWords'),
    pinnedPlanId: m.pinnedPlanId,
  };
}
