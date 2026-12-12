import type { PlanSong, ReviewReason, SpotifyTrack } from '../../shared/types.js';
import { normalizeName, normalizeTitle } from './normalize.js';

const TITLE_WEIGHT = 0.7;
const ARTIST_WEIGHT = 0.3;
const HINT_BOOST = 0.1;
const HINT_MIN_SIMILARITY = 0.9;

function tokens(s: string): string[] {
  return s === '' ? [] : s.split(' ');
}

/** Dice coefficient over word tokens (multiset-aware). Exact equality of non-empty strings is 1. */
function titleSimilarity(a: string, b: string): number {
  if (a === '' || b === '') return 0;
  if (a === b) return 1;
  const ta = tokens(a);
  const tb = tokens(b);
  const counts = new Map<string, number>();
  for (const t of tb) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of ta) {
    const n = counts.get(t) ?? 0;
    if (n > 0) {
      common++;
      counts.set(t, n - 1);
    }
  }
  return (2 * common) / (ta.length + tb.length);
}

/** Split a PCO author string into display names. */
export function parseAuthors(author: string | null): string[] {
  if (!author) return [];
  return author
    .split(/\s*(?:,|;|&|\band\b|\/)\s*/i)
    .map((n) => n.replace(/\s+/g, ' ').trim())
    .filter((n) => n.length > 0);
}

function isSubset(a: string[], b: string[]): boolean {
  const set = new Set(b);
  return a.length > 0 && a.every((t) => set.has(t));
}

/** Word-level overlap: all tokens of one name appear among the tokens of the other. */
function artistOverlap(authors: string[], artists: string[]): boolean {
  const as = authors.map((n) => tokens(normalizeName(n))).filter((t) => t.length > 0);
  const ts = artists.map((n) => tokens(normalizeName(n))).filter((t) => t.length > 0);
  return ts.some((t) => as.some((a) => isSubset(t, a) || isSubset(a, t)));
}

/** Score in [0, 1]: title similarity dominant, artist overlap a boost, hint-title match a small boost. */
export function scoreCandidate(
  song: Pick<PlanSong, 'title' | 'author'>,
  track: SpotifyTrack,
  hintTitles: string[],
): number {
  const trackTitle = normalizeTitle(track.name);
  let score = TITLE_WEIGHT * titleSimilarity(normalizeTitle(song.title), trackTitle);
  if (artistOverlap(parseAuthors(song.author), track.artists ?? [])) score += ARTIST_WEIGHT;
  const hinted = hintTitles.some(
    (h) => titleSimilarity(normalizeTitle(h), trackTitle) >= HINT_MIN_SIMILARITY,
  );
  if (hinted) score += HINT_BOOST;
  return Math.min(1, Math.max(0, score));
}

export interface RankOptions { threshold: number; margin: number; keep: number }
export interface RankResult {
  ranked: { track: SpotifyTrack; score: number }[];
  needsReview: ReviewReason | null;
}

export function rankCandidates(
  song: Pick<PlanSong, 'title' | 'author'>,
  tracks: SpotifyTrack[],
  hintTitles: string[],
  opts: RankOptions,
): RankResult {
  const seen = new Set<string>();
  const ranked: { track: SpotifyTrack; score: number }[] = [];
  for (const track of tracks) {
    // Fail closed: anything not strictly explicit === false is dropped.
    if (track.explicit !== false) continue;
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    ranked.push({ track, score: scoreCandidate(song, track, hintTitles) });
  }
  ranked.sort((a, b) => b.score - a.score || (a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0));
  const top = ranked[0];
  if (!top) return { ranked: [], needsReview: 'no_match' };
  const kept = ranked.slice(0, Math.max(1, opts.keep));
  if (top.score < opts.threshold) return { ranked: kept, needsReview: 'low_confidence' };
  const second = ranked[1];
  if (second && top.score - second.score <= opts.margin + 1e-9) {
    // Same recording (same normalised title, overlapping artists) is not a real ambiguity.
    const sameRecording =
      normalizeTitle(top.track.name) === normalizeTitle(second.track.name) &&
      artistOverlap(top.track.artists ?? [], second.track.artists ?? []);
    if (!sameRecording) return { ranked: kept, needsReview: 'close_call' };
  }
  return { ranked: kept, needsReview: null };
}

function q(value: string): string {
  return value.replace(/"/g, '').replace(/\s+/g, ' ').trim();
}

export function searchQueries(song: PlanSong, hintTitles: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (query: string): void => {
    const key = query.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(query);
    }
  };
  const title = q(song.title);
  const first = parseAuthors(song.author).map(q).find((n) => n !== '');
  if (title !== '' && first) add(`track:"${title}" artist:"${first}"`);
  if (title !== '') add(`"${title}"`);
  for (const h of hintTitles) {
    const v = q(h);
    if (v !== '') add(`"${v}"`);
  }
  return out;
}
