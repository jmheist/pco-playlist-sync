import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkForUpdate,
  clearUpdateCache,
  compareSemver,
  parseSemver,
  REPO,
  repoFromPackage,
  UPDATE_CACHE_MS,
} from '../../../src/server/updates/check.js';

const R = 'acme/pco-playlist-sync';

type Rel = { tag_name: string; prerelease?: boolean; draft?: boolean; html_url?: string };
const rel = (tag: string, extra: Partial<Rel> = {}): Rel => ({ tag_name: tag, prerelease: false, html_url: `https://gh/${tag}`, ...extra });

function fetchOf(releases: Rel[] | (() => Response)) {
  return vi.fn<typeof fetch>(async () => (typeof releases === 'function' ? releases() : Response.json(releases)));
}

const cmp = (a: string, b: string) => Math.sign(compareSemver(parseSemver(a)!, parseSemver(b)!));

beforeEach(() => clearUpdateCache());

describe('semver', () => {
  it('parses with or without v, and rejects non-semver', () => {
    expect(parseSemver('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseSemver('1.2.3-beta.10+build.5')).toEqual({ major: 1, minor: 2, patch: 3, pre: ['beta', 10] });
    for (const bad of ['1.2', '01.2.3', '1.2.3-', 'latest', '']) expect(parseSemver(bad)).toBeNull();
  });

  it('orders numerically, not lexically', () => {
    expect(cmp('1.10.0', '1.9.0')).toBe(1);
    expect(cmp('2.0.0', '1.99.99')).toBe(1);
    expect(cmp('1.2.3', '1.2.3')).toBe(0);
    expect(cmp('1.2.3+a', '1.2.3+b')).toBe(0);
  });

  it('follows SemVer 2.0 prerelease precedence', () => {
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1-beta.1',
    ];
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(cmp(ordered[i]!, ordered[i + 1]!), `${ordered[i]} < ${ordered[i + 1]}`).toBe(-1);
      expect(cmp(ordered[i + 1]!, ordered[i]!)).toBe(1);
    }
  });
});

describe('checkForUpdate', () => {
  const releases = [rel('v1.2.0'), rel('v1.3.0-beta.2', { prerelease: true }), rel('v1.1.0'), rel('v2.0.0', { draft: true }), rel('nightly')];

  it('stable ignores prereleases and drafts', async () => {
    const f = fetchOf(releases);
    expect(await checkForUpdate('1.1.0', 'stable', f, { repo: R })).toEqual({ latest: '1.2.0', newer: true, notesUrl: 'https://gh/v1.2.0' });
    expect(String(f.mock.calls[0]![0])).toBe(`https://api.github.com/repos/${R}/releases?per_page=50`);
  });

  it('beta includes prereleases', async () => {
    expect(await checkForUpdate('1.2.0', 'beta', fetchOf(releases), { repo: R })).toEqual({
      latest: '1.3.0-beta.2',
      newer: true,
      notesUrl: 'https://gh/v1.3.0-beta.2',
    });
  });

  it('a beta user on a prerelease sees the final release as newer; same version is not newer', async () => {
    expect((await checkForUpdate('1.2.0-rc.1', 'stable', fetchOf(releases), { repo: R }))!.newer).toBe(true);
    clearUpdateCache();
    expect((await checkForUpdate('1.2.0', 'stable', fetchOf(releases), { repo: R }))!.newer).toBe(false);
    clearUpdateCache();
    expect((await checkForUpdate('1.3.0-beta.10', 'beta', fetchOf(releases), { repo: R }))!.newer).toBe(false);
  });

  it('caches lookups for 24 h per channel', async () => {
    let t = new Date('2026-12-11T00:00:00Z').getTime();
    const now = () => new Date(t);
    const f = fetchOf(releases);
    await checkForUpdate('1.0.0', 'stable', f, { repo: R, now });
    t += UPDATE_CACHE_MS - 1;
    await checkForUpdate('1.0.0', 'stable', f, { repo: R, now });
    expect(f).toHaveBeenCalledTimes(1);
    await checkForUpdate('1.0.0', 'beta', f, { repo: R, now });
    expect(f).toHaveBeenCalledTimes(2);
    t += 1;
    await checkForUpdate('1.0.0', 'stable', f, { repo: R, now });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('returns null on failures (HTTP error, network error, bad JSON) without caching them', async () => {
    const http = fetchOf(() => new Response('nope', { status: 500 }));
    expect(await checkForUpdate('1.0.0', 'stable', http, { repo: R })).toBeNull();
    expect(await checkForUpdate('1.0.0', 'stable', http, { repo: R })).toBeNull();
    expect(http).toHaveBeenCalledTimes(2);
    const net = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await checkForUpdate('1.0.0', 'stable', net, { repo: R })).toBeNull();
    expect(await checkForUpdate('1.0.0', 'stable', fetchOf(() => Response.json({ message: 'x' })), { repo: R })).toBeNull();
  });

  it('returns null with no usable releases, an invalid current version, or the placeholder repo', async () => {
    expect(await checkForUpdate('1.0.0', 'stable', fetchOf([rel('v2.0.0-beta.1', { prerelease: true })]), { repo: R })).toBeNull();
    const f = fetchOf(releases);
    expect(await checkForUpdate('dev', 'stable', f, { repo: R })).toBeNull();
    expect(REPO).toBe('jmheist/pco-playlist-sync');
    expect(await checkForUpdate('1.0.0', 'stable', f, { repo: 'OWNER/pco-playlist-sync' })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});

describe('repoFromPackage', () => {
  it('reads owner/name from the usual package.json "repository" forms', () => {
    expect(repoFromPackage({ repository: 'acme/pco-playlist-sync' })).toBe('acme/pco-playlist-sync');
    expect(repoFromPackage({ repository: 'github:acme/pco-playlist-sync' })).toBe('acme/pco-playlist-sync');
    expect(repoFromPackage({ repository: 'https://github.com/acme/pco-playlist-sync.git' })).toBe('acme/pco-playlist-sync');
    expect(repoFromPackage({ repository: { type: 'git', url: 'git+https://github.com/acme/pco-playlist-sync.git' } })).toBe(
      'acme/pco-playlist-sync',
    );
  });
  it('gives null when absent or not a GitHub repo (the placeholder then applies: no request)', () => {
    expect(repoFromPackage({})).toBeNull();
    expect(repoFromPackage({ repository: 'https://gitlab.com/acme/x' })).toBeNull();
    expect(repoFromPackage({ repository: 42 })).toBeNull();
  });
});
