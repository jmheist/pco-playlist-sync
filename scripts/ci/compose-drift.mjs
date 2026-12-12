/* global process, console */
// Usage: node scripts/ci/compose-drift.mjs
// Fails when the compose file embedded in an installer script differs from compose.yaml beyond the known,
// intentional differences (comments and blank lines; the proxmox installer pins host port 8888).
import { readFileSync } from 'node:fs';

const normalise = (text) =>
  text
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));

export function heredoc(script, marker = 'COMPOSE') {
  const lines = script.split('\n');
  const start = lines.findIndex((l) => l.includes(`<<'${marker}'`));
  if (start === -1) throw new Error(`no <<'${marker}' heredoc found`);
  const end = lines.findIndex((l, i) => i > start && l === marker);
  if (end === -1) throw new Error(`heredoc ${marker} is not terminated`);
  return lines.slice(start + 1, end).join('\n');
}

export function diff(reference, candidate) {
  const a = normalise(reference);
  const b = normalise(candidate);
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) out.push(`line ${i + 1}: compose.yaml has ${JSON.stringify(a[i])}, installer has ${JSON.stringify(b[i])}`);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const reference = readFileSync('compose.yaml', 'utf8');
  let failed = false;
  for (const [script, portFix] of [
    ['scripts/install-mac.sh', (s) => s],
    // The proxmox installer has no port variable: it always publishes 8888.
    ['scripts/install-proxmox.sh', (s) => s.replace('"8888:8888"', '"${PPS_PORT:-8888}:8888"')],
  ]) {
    const embedded = portFix(heredoc(readFileSync(script, 'utf8')));
    const problems = diff(reference, embedded);
    if (problems.length) {
      failed = true;
      console.error(`${script} has drifted from compose.yaml:\n  ${problems.join('\n  ')}`);
    } else {
      console.log(`ok: ${script} matches compose.yaml`);
    }
  }
  process.exit(failed ? 1 : 0);
}
