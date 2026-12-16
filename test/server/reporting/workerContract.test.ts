import { describe, expect, it } from 'vitest';
import { ATTENTION_KEYS, ERROR_KINDS, REVIEW_KEYS } from '../../../src/shared/report.js';
import { collectReport } from '../../../src/server/reporting/collect.js';
import { apiKeys, mappings, songMatches, syncRunItems, syncRuns, users } from '../../../src/server/db/schema.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import * as worker from '../../../reporter/src/validate.js';
import { makeTestDb } from '../../helpers/db.js';

// The Worker is a separate package with its own copy of the report shape; these tests keep the two in step.
describe('Worker contract', () => {
  it('the Worker key lists equal the app key lists', () => {
    expect([...worker.ERROR_KINDS]).toEqual([...ERROR_KINDS]);
    expect([...worker.ATTENTION_KEYS]).toEqual([...ATTENTION_KEYS]);
    expect([...worker.REVIEW_KEYS]).toEqual([...REVIEW_KEYS]);
  });

  it('the Worker accepts a real report from a seeded database', () => {
    const { db } = makeTestDb();
    const settings = createSettings(db);
    const now = new Date('2026-12-16T12:00:00Z');
    const ago = (ms: number) => new Date(now.getTime() - ms);
    db.insert(users).values({ id: 'u1', email: 'a@x.test', passwordHash: 'h', role: 'owner', createdAt: ago(5 * 86_400_000) }).run();
    db.insert(apiKeys).values({ id: 'k1', name: 'one', keyHash: 'h1', prefix: 'p' }).run();
    db.insert(mappings).values([
      { id: 'm1', type: 'setlist', name: 'A', spotifyPlaylistId: 's1' },
      { id: 'm2', type: 'plan', name: 'B', spotifyPlaylistId: 's2', state: 'needs_attention', attentionReason: 'sync_error' },
    ]).run();
    db.insert(songMatches).values({ id: 'sm1', pcoSongId: 'p1', source: 'auto', needsReview: true, reviewReason: 'no_match', spotifyTrackId: null, updatedAt: ago(1000) }).run();
    db.insert(syncRuns).values({ id: 'r1', trigger: 'manual', status: 'partial', startedAt: ago(5000), finishedAt: ago(4000) }).run();
    db.insert(syncRunItems).values([
      { id: 'i1', runId: 'r1', mappingId: 'm1', result: 'updated' },
      { id: 'i2', runId: 'r1', mappingId: 'm2', result: 'error', errorKind: 'spotify_rate_limit' },
    ]).run();
    const report = collectReport(db, settings, {
      installId: '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b', appVersion: '0.0.0-beta.26', runtime: 'node', arch: 'arm64', now,
    });
    expect(worker.validateReport(report)).not.toBeNull();
  });
});
