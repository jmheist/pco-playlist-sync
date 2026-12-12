import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const beta = resolve('scripts/ci/beta-version.sh');
const latest = resolve('scripts/ci/latest-release.sh');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function repo(tags: string[], version = '0.3.0'): string {
  const dir = mkdtempSync(join(tmpdir(), 'pps-beta-'));
  dirs.push(dir);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a');
  for (const t of tags) git('tag', t);
  return dir;
}
const run = (script: string, cwd: string, ...args: string[]) => spawnSync(script, args, { cwd, encoding: 'utf8' });

describe('beta-version.sh', () => {
  it('bumps the patch of the latest stable tag', () => {
    const r = run(beta, repo(['v0.1.0', 'v0.2.0', 'v0.10.0', 'v0.11.0-beta.3']), '7');
    expect(r.stdout.trim()).toBe('0.10.1-beta.7');
  });

  it('uses package.json when there is no stable tag', () => {
    expect(run(beta, repo(['v0.4.0-beta.1']), '2').stdout.trim()).toBe('0.3.0-beta.2');
  });

  it('requires the run number', () => {
    expect(run(beta, repo([])).status).toBe(2);
  });
});

describe('latest-release.sh', () => {
  it('prints nothing and succeeds with no tags', () => {
    const r = run(latest, repo([]));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('skips the excluded tag', () => {
    expect(run(latest, repo(['v0.1.0', 'v0.2.0']), 'v0.2.0').stdout.trim()).toBe('v0.1.0');
  });

  it('fails outside a git repository instead of reporting no release', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pps-nogit-'));
    dirs.push(dir);
    expect(run(latest, dir).status).not.toBe(0);
  });
});
