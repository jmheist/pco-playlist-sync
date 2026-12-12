import { describe, expect, it } from 'vitest';
import { mappingSkip, mappings, users } from '../../../src/server/db/schema.js';
import { planIdsOf, skipWordsOf, skippedPlanIdsOf } from '../../../src/server/mappings/planIds.js';
import { makeTestDb } from '../../helpers/db.js';

describe('planIdsOf', () => {
  it('is empty for playlists that are not plan playlists', () => {
    expect(planIdsOf({ type: 'setlist', planId: '1', planIdsJson: '["1"]' })).toEqual([]);
    expect(planIdsOf({ type: 'songbook', planId: null, planIdsJson: null })).toEqual([]);
  });
  it('returns the stored list when it contains planId', () => {
    expect(planIdsOf({ type: 'plan', planId: '1', planIdsJson: '["1","2"]' })).toEqual(['1', '2']);
  });
  it('falls back to planId when the list is null, unreadable or stale', () => {
    expect(planIdsOf({ type: 'plan', planId: '1', planIdsJson: null })).toEqual(['1']);
    expect(planIdsOf({ type: 'plan', planId: '1', planIdsJson: 'nope' })).toEqual(['1']);
    expect(planIdsOf({ type: 'plan', planId: '1', planIdsJson: '{"a":1}' })).toEqual(['1']);
    expect(planIdsOf({ type: 'plan', planId: '9', planIdsJson: '["1","2"]' })).toEqual(['9']);
    expect(planIdsOf({ type: 'plan', planId: null, planIdsJson: null })).toEqual([]);
  });
});

describe('skipWordsOf', () => {
  it('parses the stored list or returns []', () => {
    expect(skipWordsOf({ skipWordsJson: '["Funeral","Wedding"]' })).toEqual(['Funeral', 'Wedding']);
    expect(skipWordsOf({ skipWordsJson: null })).toEqual([]);
    expect(skipWordsOf({ skipWordsJson: 'bad' })).toEqual([]);
    expect(skipWordsOf({ skipWordsJson: '[1,2]' })).toEqual([]);
  });
});

describe('skippedPlanIdsOf', () => {
  it('returns the skipped plan ids of one mapping', () => {
    const { db } = makeTestDb();
    for (const id of ['m1', 'm2']) {
      db.insert(mappings).values({ id, type: 'plan', name: id, spotifyPlaylistId: `sp-${id}`, planId: '1' }).run();
    }
    db.insert(mappingSkip)
      .values([
        { mappingId: 'm1', planId: 'a', skippedAt: new Date() },
        { mappingId: 'm1', planId: 'b', skippedAt: new Date() },
        { mappingId: 'm2', planId: 'c', skippedAt: new Date() },
      ])
      .run();
    expect(skippedPlanIdsOf(db, 'm1')).toEqual(new Set(['a', 'b']));
    expect(skippedPlanIdsOf(db, 'none')).toEqual(new Set());
    void users;
  });
});
