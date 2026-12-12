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

type ScoredSong = Pick<PlanSong, 'title' | 'author'> & { arrangementName?: string | null };

const NOISE_PHRASES = [
  'default arrangement', 'lead sheet', 'original key', 'default', 'original', 'standard', 'acoustic', 'chart',
  'arrangement', 'live', 'kids', 'youth', 'band', 'choir', 'version', 'cover',
];
const BARE_KEY = /^[a-g][#b]?m?$/;

/** The arrangement name as an artist name, or null when it is only noise ("Default Arrangement", "Bb"...). */
export function arrangementArtist(name: string | null | undefined): string | null {
  if (!name) return null;
  let n = ` ${normalizeName(name)} `.replace(/ key of [a-g]b? /g, ' ');
  for (const phrase of NOISE_PHRASES) n = n.split(` ${phrase} `).join(' ');
  // Removing a phrase leaves its trailing space behind, so a second pass catches adjacent phrases.
  for (const phrase of NOISE_PHRASES) n = n.split(` ${phrase} `).join(' ');
  const rest = n.trim().replace(/\s+/g, ' ');
  if (rest === '' || BARE_KEY.test(rest)) return null;
  return name.trim();
}

const VIDEO_NOISE = /\b(?:official|music video|lyric video|lyrics|video|audio|visualizer|live|acoustic|cover)\b/gi;

/** Ways to read a video title as "<title> <sep> <artist>", "<artist> <sep> <title>", or "<title> (<artist>)". */
function videoSplits(video: string): { title: string; artist: string }[] {
  const out: { title: string; artist: string }[] = [];
  const parts = video.split(/\s+[-–—|]\s+/).map((p) => p.trim()).filter((p) => p !== '');
  if (parts.length >= 2) {
    parts.forEach((p, i) => out.push({ title: p, artist: parts.filter((_, j) => j !== i).join(' ') }));
  }
  const paren = /^(.*\S)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(video);
  if (paren) out.push({ title: paren[1]!, artist: paren[2]! });
  return out
    .map((x) => ({ title: x.title, artist: x.artist.replace(/[([][^()[\]]*[)\]]/g, ' ').replace(VIDEO_NOISE, ' ').replace(/\s+/g, ' ').trim() }))
    .filter((x) => x.artist !== '');
}

/** Artist names read from video titles whose title part matches the song title. */
function hintArtists(songTitle: string, hintTitles: string[]): string[] {
  const title = normalizeTitle(songTitle);
  const out: string[] = [];
  for (const h of hintTitles) {
    for (const sp of videoSplits(h)) {
      if (titleSimilarity(normalizeTitle(sp.title), title) >= HINT_MIN_SIMILARITY) out.push(sp.artist);
    }
  }
  return out;
}

/** Score in [0, 1]: title similarity dominant, artist overlap a boost, hint-title match a small boost. */
export function scoreCandidate(
  song: ScoredSong,
  track: SpotifyTrack,
  hintTitles: string[],
): number {
  const trackTitle = normalizeTitle(track.name);
  let score = TITLE_WEIGHT * titleSimilarity(normalizeTitle(song.title), trackTitle);
  const arr = arrangementArtist(song.arrangementName);
  const names = [...parseAuthors(song.author), ...(arr ? [arr] : []), ...hintArtists(song.title, hintTitles)];
  if (artistOverlap(names, track.artists ?? [])) score += ARTIST_WEIGHT;
  const hinted = hintTitles.some(
    (h) =>
      titleSimilarity(normalizeTitle(h), trackTitle) >= HINT_MIN_SIMILARITY ||
      videoSplits(h).some((sp) => titleSimilarity(normalizeTitle(sp.title), trackTitle) >= HINT_MIN_SIMILARITY),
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
  song: ScoredSong,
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

export function searchQueries(song: ScoredSong, hintTitles: string[]): string[] {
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
  const arr = arrangementArtist(song.arrangementName);
  if (title !== '' && arr) add(`${title} ${q(arr)}`);
  for (const h of hintTitles) {
    const v = q(h);
    if (v !== '') add(`"${v}"`);
  }
  return out;
}
