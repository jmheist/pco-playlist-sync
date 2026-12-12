/**
 * Playlist name placeholders, shared by the server (validation, renaming during sync) and the web form
 * (help text, preview, inline errors). Pure functions, no I/O.
 */
import type { PlaylistType } from './types.js';

export const PLACEHOLDERS = ['plan-title', 'plan-date'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** Spotify's limit for a playlist name. */
export const MAX_PLAYLIST_NAME = 100;

/** Anything in braces that looks like a placeholder: letters, digits and dashes. Other braces are plain text. */
const TOKEN = /\{([a-z0-9][a-z0-9-]*)\}/gi;

/** The placeholder-like tokens in a name, lower-cased, in order (repeats kept). */
export function placeholdersIn(name: string): string[] {
  return [...name.matchAll(TOKEN)].map((m) => m[1]!.toLowerCase());
}

export const hasPlaceholders = (name: string): boolean => placeholdersIn(name).length > 0;

export type NameProblem =
  | { code: 'name_placeholder_unknown'; placeholder: string; message: string }
  | { code: 'name_placeholder_not_allowed'; placeholder: string; message: string };

const list = PLACEHOLDERS.map((p) => `{${p}}`).join(' or ');

/** Why a name can't be used for this playlist type, or null if it can. */
export function nameProblem(name: string, type: PlaylistType): NameProblem | null {
  for (const p of placeholdersIn(name)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(p)) {
      return { code: 'name_placeholder_unknown', placeholder: p, message: `{${p}} isn’t a placeholder. Use ${list}.` };
    }
  }
  const first = placeholdersIn(name)[0];
  if (first && type === 'songbook') {
    return {
      code: 'name_placeholder_not_allowed',
      placeholder: first,
      message: `Songbook playlists cover many plans, so {${first}} can’t be used here. Remove it, or choose Setlist or One plan.`,
    };
  }
  return null;
}

/** Takes every placeholder out and tidies the separators and spaces left behind. */
export function stripPlaceholders(name: string): string {
  return name
    .replace(TOKEN, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s–—:|·,/-]+|[\s–—:|·,/-]+$/g, '')
    .replace(/([–—:|·,/-])\s*(?=[–—:|·,/-])/g, '')
    .trim();
}

/** "Dec 13" from a local day "2026-12-13". */
export function formatPlanDate(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(d);
}

/** The plan facts a name needs: its title (if any) and its local day as YYYY-MM-DD. */
export interface NamePlan {
  title: string | null;
  date: string;
}

/** Fills the placeholders from a plan and cuts the result to Spotify's limit. */
export function renderName(template: string, plan: NamePlan): string {
  const date = formatPlanDate(plan.date);
  const title = plan.title?.trim() || date;
  const out = template.replace(TOKEN, (whole, p: string) => {
    const key = p.toLowerCase();
    if (key === 'plan-title') return title;
    if (key === 'plan-date') return date;
    return whole;
  });
  const clean = out.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_PLAYLIST_NAME ? clean.slice(0, MAX_PLAYLIST_NAME - 1).trimEnd() + '…' : clean;
}
