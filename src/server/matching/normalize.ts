const TAG_WORDS = 'live|en vivo|ao vivo|feat|ft|remaster(?:ed)?|version|edit|acoustic|radio';
const BRACKETED = new RegExp(`[(\\[][^()\\[\\]]*\\b(?:${TAG_WORDS})\\b[^()\\[\\]]*[)\\]]`, 'gi');
const DASH_SUFFIX = new RegExp(`\\s-\\s[^-]*\\b(?:${TAG_WORDS})\\b.*$`, 'i');

const LIGATURES: Record<string, string> = { ø: 'o', œ: 'oe', æ: 'ae', ł: 'l', ß: 'ss', đ: 'd' };

function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/[øœæłßđ]/g, (c) => LIGATURES[c] ?? c)
    .normalize('NFD')
    // Only fold accents on Latin base letters; other scripts rely on combining marks.
    .replace(/([a-z])[̀-ͯ]+/g, '$1')
    .normalize('NFC')
    .replace(/['’‘`]/g, '');
}

function collapse(s: string): string {
  return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

/** Lowercase, strip accents and tagged (live/feat/remaster...) segments, collapse punctuation. */
export function normalizeTitle(s: string): string {
  const folded = fold(s ?? '').replace(BRACKETED, ' ').replace(DASH_SUFFIX, ' ');
  return collapse(folded);
}

/** Lowercase, strip accents, collapse punctuation and whitespace. */
export function normalizeName(s: string): string {
  return collapse(fold(s ?? ''));
}
