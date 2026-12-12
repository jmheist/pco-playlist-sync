import { afterEach, vi } from 'vitest';
import { pcoMockRegistry } from './mocks/pco.js';
import { spotifyMockRegistry } from './mocks/spotify.js';

// Tests only: hash passwords with minimal argon2 cost. Production keeps the library defaults (m=19456 KiB, t=2),
// whose ~50 ms per hash starved other tests of their 5 s budget when the suite ran under load.
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const real = await importOriginal<typeof import('@node-rs/argon2')>();
  return {
    ...real,
    hashSync: (password: string | Buffer, options?: Parameters<typeof real.hashSync>[1]) =>
      real.hashSync(password, { ...options, memoryCost: 8, timeCost: 1, parallelism: 1 }),
  };
});

// Global write guard: any test that caused a non-GET to the PCO host fails,
// even if the application code swallowed the error. Tests that deliberately
// provoke a violation must clear `state.violations` themselves.
afterEach(() => {
  const violations = pcoMockRegistry.flatMap((s) => s.violations.splice(0));
  if (violations.length) throw new Error(`PCO write guard: ${violations.join('; ')}`);
});

// Global explicit guard: any test whose code wrote an explicit (or unknown) track to a Spotify mock playlist fails.
afterEach(() => {
  const violations = spotifyMockRegistry.flatMap((s) => s.violations.splice(0));
  if (violations.length) throw new Error(`Spotify explicit guard: ${violations.join('; ')}`);
});
