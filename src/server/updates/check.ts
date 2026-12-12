/**
 * Update check against GitHub Releases.
 *
 * REPO is the GitHub "owner/name" the releases are published under. At startup the app uses package.json's
 * "repository" field instead when it names a GitHub repo (see repoFromPackage). A repo whose owner is the old
 * placeholder "OWNER" makes no request and reports nothing.
 */
export const REPO = 'jmheist/pco-playlist-sync';
const PLACEHOLDER_OWNER = 'OWNER';

/** "owner/name" from a package.json "repository" field (shorthand, github: prefix, URL or { url }); null otherwise. */
export function repoFromPackage(pkg: { repository?: unknown }): string | null {
  const r = pkg.repository;
  const raw = typeof r === 'string' ? r : r && typeof r === 'object' && typeof (r as { url?: unknown }).url === 'string' ? (r as { url: string }).url : null;
  if (!raw) return null;
  const m =
    /^(?:github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(raw) ??
    /^(?:git\+)?(?:https?|ssh|git):\/\/(?:git@)?github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(raw);
  return m ? `${m[1]}/${m[2]}` : null;
}

export const UPDATE_CACHE_MS = 24 * 3_600_000;
const GITHUB_API = 'https://api.github.com';

/** The global fetch, for the update check (this module is allow-listed for outbound HTTP). */
export const updateFetch: typeof fetch = (input, init) => fetch(input, init);

export type UpdateChannel = 'stable' | 'beta';

export interface UpdateInfo {
  latest: string;
  newer: boolean;
  notesUrl: string;
}

export interface CheckOptions {
  repo?: string;
  now?: () => Date;
}

// ---- semver (2.0.0 precedence; build metadata ignored) ----

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre: (string | number)[];
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Parses "1.2.3", "v1.2.3-beta.1+build"; null if not semver. */
export function parseSemver(v: string): SemVer | null {
  const m = SEMVER_RE.exec(v.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
  };
}

/** Negative if a < b, 0 if equal precedence, positive if a > b. */
export function compareSemver(a: SemVer, b: SemVer): number {
  for (const k of ['major', 'minor', 'patch'] as const) {
    if (a[k] !== b[k]) return a[k] - b[k];
  }
  // A release ranks above any of its prereleases.
  if (!a.pre.length || !b.pre.length) return (a.pre.length ? -1 : 0) - (b.pre.length ? -1 : 0);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1; // fewer identifiers ranks lower
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1; // numeric identifiers rank below alphanumeric
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1; // ASCII order
  }
  return 0;
}

// ---- GitHub ----

interface RawRelease {
  tag_name?: unknown;
  prerelease?: unknown;
  draft?: unknown;
  html_url?: unknown;
}
interface Release {
  version: string;
  parsed: SemVer;
  prerelease: boolean;
  url: string;
}

const cache = new Map<string, { at: number; release: Release | null }>();

/** Test seam: forget cached release lookups. */
export function clearUpdateCache(): void {
  cache.clear();
}

async function latestRelease(repo: string, channel: UpdateChannel, fetchFn: typeof fetch): Promise<Release | null> {
  const res = await fetchFn(`${GITHUB_API}/repos/${repo}/releases?per_page=50`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'pco-playlist-sync-update-check' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub releases HTTP ${res.status}`);
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body)) throw new Error('Unexpected GitHub releases response');
  let best: Release | null = null;
  for (const r of body as RawRelease[]) {
    if (r.draft === true || typeof r.tag_name !== 'string') continue;
    const parsed = parseSemver(r.tag_name);
    if (!parsed) continue;
    const prerelease = r.prerelease === true || parsed.pre.length > 0;
    if (prerelease && channel === 'stable') continue;
    if (!best || compareSemver(parsed, best.parsed) > 0) {
      best = {
        version: r.tag_name.trim().replace(/^v/, ''),
        parsed,
        prerelease,
        url: typeof r.html_url === 'string' ? r.html_url : `https://github.com/${repo}/releases`,
      };
    }
  }
  return best;
}

/**
 * Latest GitHub release for the channel (stable: releases only; beta: prereleases too) and whether it is newer
 * than `currentVersion`. Lookups are cached for 24 h per repo and channel. Any failure gives null.
 */
export async function checkForUpdate(
  currentVersion: string,
  channel: UpdateChannel,
  fetchFn: typeof fetch,
  opts: CheckOptions = {},
): Promise<UpdateInfo | null> {
  const repo = opts.repo ?? REPO;
  if (repo.startsWith(`${PLACEHOLDER_OWNER}/`) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  const current = parseSemver(currentVersion);
  if (!current) return null;
  const now = (opts.now ?? (() => new Date()))().getTime();
  const key = `${repo}|${channel}`;
  let hit = cache.get(key);
  if (!hit || now - hit.at >= UPDATE_CACHE_MS) {
    try {
      hit = { at: now, release: await latestRelease(repo, channel, fetchFn) };
    } catch {
      return null; // failures are not cached; the next check tries again
    }
    cache.set(key, hit);
  }
  if (!hit.release) return null;
  return { latest: hit.release.version, newer: compareSemver(hit.release.parsed, current) > 0, notesUrl: hit.release.url };
}
