/**
 * Rules for skipping plans, shared by the server (sync, API validation) and the web form.
 * Pure functions, no I/O.
 */

export const MAX_SKIP_WORDS = 20;
export const MAX_SKIP_WORD = 50;
export const MAX_PLANS = 20;

export class SkipWordsError extends Error {
  readonly code = 'skip_words_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'SkipWordsError';
  }
}

/** Case- and accent-insensitive form of a title or word. */
export function foldTitle(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Trims, drops empties, dedupes by folded form (first spelling and order kept). Throws SkipWordsError on bad input. */
export function normalizeSkipWords(words: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of words) {
    const word = raw.trim();
    if (!word) continue;
    const key = foldTitle(word);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
  }
  if (out.length > MAX_SKIP_WORDS) {
    throw new SkipWordsError(`Use at most ${MAX_SKIP_WORDS} skip words.`);
  }
  if (out.some((w) => w.length > MAX_SKIP_WORD)) {
    throw new SkipWordsError(`Each skip word can be at most ${MAX_SKIP_WORD} characters.`);
  }
  return out;
}

export type SkipReason = { kind: 'plan' } | { kind: 'word'; word: string; scope: 'playlist' | 'all' };

export interface SkipInput {
  skippedPlanIds: ReadonlySet<string> | readonly string[];
  playlistWords: readonly string[];
  globalWords: readonly string[];
  pinnedPlanId: string | null;
}

const hasId = (ids: SkipInput['skippedPlanIds'], id: string): boolean =>
  'has' in ids ? ids.has(id) : ids.includes(id);

/** Why a plan is skipped, or null. The pinned plan is never skipped. */
export function skipReason(plan: { id: string; title: string | null }, input: SkipInput): SkipReason | null {
  if (input.pinnedPlanId !== null && plan.id === input.pinnedPlanId) return null;
  if (hasId(input.skippedPlanIds, plan.id)) return { kind: 'plan' };
  if (!plan.title) return null;
  const title = foldTitle(plan.title);
  const matches = (w: string): boolean => {
    const f = foldTitle(w.trim());
    return f !== '' && title.includes(f);
  };
  const p = input.playlistWords.find(matches);
  if (p !== undefined) return { kind: 'word', word: p, scope: 'playlist' };
  const g = input.globalWords.find(matches);
  if (g !== undefined) return { kind: 'word', word: g, scope: 'all' };
  return null;
}

export function withoutSkipped<T extends { id: string; title: string | null }>(plans: T[], input: SkipInput): T[] {
  return plans.filter((p) => skipReason(p, input) === null);
}
