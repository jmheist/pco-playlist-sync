import type { SongLink } from '../../shared/types.js';

const TTL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 3000;
const cache = new Map<string, { title: string; at: number }>();

/** Test seam. */
export function clearHintTitleCache(): void {
  cache.clear();
}

async function oembedTitle(url: string, fetchFn: typeof fetch): Promise<string | null> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.title;
  try {
    const res = await fetchFn(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { title?: unknown };
    if (typeof json.title !== 'string' || json.title.trim() === '') return null;
    const title = json.title.trim();
    cache.set(url, { title, at: Date.now() });
    return title;
  } catch {
    return null; // hints are best-effort
  }
}

/** Titles of the song's YouTube links (a hint for search). Never throws. */
export async function fetchHintTitles(links: SongLink[], fetchFn: typeof fetch = fetch): Promise<string[]> {
  const urls = [...new Set(links.filter((l) => l.kind === 'youtube').map((l) => l.url))];
  const titles = await Promise.all(urls.map((u) => oembedTitle(u, fetchFn)));
  return titles.filter((t): t is string => t !== null);
}
