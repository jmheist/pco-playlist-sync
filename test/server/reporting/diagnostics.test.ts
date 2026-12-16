import { describe, expect, it } from 'vitest';
import { buildDiagnostics } from '../../../src/server/reporting/diagnostics.js';
import { mappings, songMatches, syncRunItems, syncRuns } from '../../../src/server/db/schema.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { makeTestDb } from '../../helpers/db.js';

const now = new Date('2026-12-16T12:00:00Z');
const o = { appVersion: '1.2.3', runtime: 'docker' as const, arch: 'arm64', now };

describe('buildDiagnostics', () => {
  it('starts with the marker and a version line, and counts playlists and review reasons', () => {
    const { db } = makeTestDb();
    const settings = createSettings(db);
    db.insert(mappings).values([
      { id: 'm1', type: 'setlist', name: 'Secret Playlist Name', spotifyPlaylistId: 's1' },
      { id: 'm2', type: 'plan', name: 'Other', spotifyPlaylistId: 's2', enabled: false },
    ]).run();
    db.insert(songMatches).values({ id: 'sm1', pcoSongId: 'p1', source: 'auto', needsReview: true, reviewReason: 'no_match' }).run();
    const text = buildDiagnostics(db, settings, o);
    const lines = text.split('\n');
    expect(lines[0]).toBe('<!-- Describe what went wrong above this line. -->');
    expect(text).toContain('**Version:** 1.2.3 (stable), docker, arm64');
    expect(text).toMatch(/setlist/);
    expect(text).toMatch(/no_match/);
    expect(text).not.toContain('Secret Playlist Name');
  });

  it('lists the last 10 failed items by kind and never the message', () => {
    const { db } = makeTestDb();
    const settings = createSettings(db);
    db.insert(syncRuns).values({ id: 'r1', trigger: 'schedule', status: 'error', startedAt: now, finishedAt: now } as never).run();
    for (let i = 0; i < 12; i++) {
      db.insert(syncRunItems).values({
        id: `i${i}`, runId: 'r1', result: 'error', error: 'boom Secret', errorKind: i === 11 ? 'pco_auth' : null,
        startedAt: new Date(now.getTime() - i * 1000), finishedAt: new Date(now.getTime() - i * 1000),
      }).run();
    }
    db.insert(syncRunItems).values({ id: 'ok', runId: 'r1', result: 'updated', startedAt: now, finishedAt: now }).run();
    const text = buildDiagnostics(db, settings, o);
    expect(text).not.toContain('Secret');
    expect(text.split('\n').filter((l) => l.startsWith('- 20') && l.includes(' — '))).toHaveLength(10);
    expect(text).toContain('— other');
    // the pco_auth one is the oldest (i=11) so it is cut off; make sure kind rendering works for a newer one
  });

  it('shows pco_auth for a recent failure', () => {
    const { db } = makeTestDb();
    const settings = createSettings(db);
    db.insert(syncRuns).values({ id: 'r1', trigger: 'schedule', status: 'error', startedAt: now, finishedAt: now } as never).run();
    db.insert(syncRunItems).values({ id: 'i1', runId: 'r1', result: 'error', error: 'boom Secret', errorKind: 'pco_auth', startedAt: now, finishedAt: now }).run();
    const text = buildDiagnostics(db, settings, o);
    expect(text).toContain('- 2026-12-16T12:00:00.000Z — pco_auth');
    expect(text).not.toContain('Secret');
  });
});
