import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { diff, heredoc } from '../../scripts/ci/compose-drift.mjs';

const compose = readFileSync('compose.yaml', 'utf8');
const mac = heredoc(readFileSync('scripts/install-mac.sh', 'utf8')) as string;

describe('compose-drift', () => {
  it('finds no drift in the current mac installer', () => {
    expect(diff(compose, mac)).toEqual([]);
  });

  it('ignores comments and blank lines', () => {
    expect(diff(compose, `# hi\n\n${mac}\n\n# bye`)).toEqual([]);
  });

  it('detects a removed stop_grace_period', () => {
    expect(diff(compose, mac.replace('    stop_grace_period: 2m', '')).length).toBeGreaterThan(0);
  });
});
