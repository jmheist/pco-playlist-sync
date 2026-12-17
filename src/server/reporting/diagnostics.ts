import { desc, eq, sql } from 'drizzle-orm';
import { ERROR_KINDS, REVIEW_KEYS, type ErrorKind } from '../../shared/report.js';
import type { Db } from '../db/client.js';
import { syncRunItems } from '../db/schema.js';
import type { Settings } from '../settings/settings.js';
import { collectReport } from './collect.js';

/**
 * Markdown the owner can paste into a bug report. Counts and coarse categories only: no names, messages or titles.
 */
export function buildDiagnostics(
  db: Db,
  settings: Settings,
  o: { appVersion: string; runtime: 'docker' | 'node'; arch: string; now: Date },
): string {
  const r = collectReport(db, settings, { installId: '', ...o });
  const p = r.playlists;
  const lines = [
    '<!-- Describe what went wrong above this line. -->',
    '',
    `**Version:** ${o.appVersion} (${r.updateChannel}), ${o.runtime}, ${o.arch}`,
    '',
    `**Playlists:** ${p.setlist} setlist, ${p.songbook} songbook, ${p.plan} plan (${p.disabled} disabled)`,
    '',
    '**Needs review:**',
  ];
  const reasons = REVIEW_KEYS.filter((k) => r.reviewQueue[k] > 0);
  if (reasons.length === 0) lines.push('- none');
  for (const k of reasons) lines.push(`- ${k}: ${r.reviewQueue[k]}`);

  lines.push('', '**Last 10 failed sync items:**');
  const failed = db
    .select({ kind: syncRunItems.errorKind, at: sql<number>`coalesce(${syncRunItems.finishedAt}, ${syncRunItems.startedAt})` })
    .from(syncRunItems)
    .where(eq(syncRunItems.result, 'error'))
    .orderBy(desc(sql`coalesce(${syncRunItems.finishedAt}, ${syncRunItems.startedAt})`))
    .limit(10)
    .all();
  if (failed.length === 0) lines.push('- none');
  for (const f of failed) {
    const kind: ErrorKind = (ERROR_KINDS as readonly string[]).includes(f.kind ?? '') ? (f.kind as ErrorKind) : 'other';
    lines.push(`- ${new Date(f.at).toISOString()} — ${kind}`);
  }
  return lines.join('\n') + '\n';
}
