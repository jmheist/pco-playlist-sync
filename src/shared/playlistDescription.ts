/**
 * Playlist description templates: the same {plan-title}/{plan-date} placeholders as names (setlist and plan only),
 * shared by the server (validation, writing to Spotify) and the web form. Pure functions, no I/O.
 */
import { fillPlaceholders, nameProblem, type NamePlan } from './playlistName.js';
import type { PlaylistType } from './types.js';

/** Spotify's limit for a playlist description. */
export const MAX_PLAYLIST_DESCRIPTION = 300;

export type DescriptionProblem =
  | { code: 'description_too_long'; message: string }
  | { code: 'description_placeholder_unknown' | 'description_placeholder_not_allowed'; placeholder: string; message: string };

/** Why a description can't be used for this playlist type, with a code for the API; null when it can. */
export function descriptionProblemDetail(text: string, type: PlaylistType): DescriptionProblem | null {
  if (text.length > MAX_PLAYLIST_DESCRIPTION) {
    return { code: 'description_too_long', message: `Spotify allows ${MAX_PLAYLIST_DESCRIPTION} characters in a description; this one has ${text.length}.` };
  }
  const p = nameProblem(text, type);
  if (!p) return null;
  const code = p.code === 'name_placeholder_unknown' ? 'description_placeholder_unknown' : 'description_placeholder_not_allowed';
  return { code, placeholder: p.placeholder, message: p.message };
}

/** A human message for why the description can't be used, or null. Blank means "use the default" and is fine. */
export function descriptionProblem(text: string, type: PlaylistType): string | null {
  return descriptionProblemDetail(text, type)?.message ?? null;
}

/** Fills the placeholders from a plan (none: takes only the placeholder tokens out), trims, and cuts to Spotify's limit. */
export function renderDescription(template: string, plan: NamePlan | null): string {
  // Free text, not a name: with no plan nothing but the tokens is touched (no punctuation or separator tidying).
  const clean = plan ? fillPlaceholders(template, plan) : template.replace(/\{[a-z0-9][a-z0-9-]*\}/gi, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(clean); // by code point, so an emoji is never cut in half
  if (clean.length <= MAX_PLAYLIST_DESCRIPTION) return clean;
  let out = '';
  for (const ch of points) {
    if (out.length + ch.length > MAX_PLAYLIST_DESCRIPTION - 1) break;
    out += ch;
  }
  return out.trimEnd() + '…';
}
