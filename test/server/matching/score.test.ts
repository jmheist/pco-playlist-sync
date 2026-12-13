import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PlanSong, SpotifyTrack } from '../../../src/shared/types.js';
import { normalizeName, normalizeTitle } from '../../../src/server/matching/normalize.js';
import {
  rankCandidates,
  scoreCandidate,
  searchQueries,
} from '../../../src/server/matching/score.js';

function track(over: Partial<SpotifyTrack> & { id: string }): SpotifyTrack {
  return {
    uri: `spotify:track:${over.id}`,
    name: 'Goodness of God',
    artists: ['Bethel Music'],
    album: 'Album',
    albumArtUrl: null,
    durationMs: 200000,
    explicit: false,
    ...over,
  };
}

function song(over: Partial<PlanSong> = {}): PlanSong {
  return {
    itemId: 'i1', sequence: 1, songId: 's1', arrangementId: null,
    title: 'Goodness of God', author: 'Jenn Johnson, Brian Johnson, Ed Cash',
    ccli: null, arrangementName: null, key: null, bpm: null, links: [],
    ...over,
  };
}

const opts = { threshold: 0.75, margin: 0.05, keep: 5 };

describe('normalizeTitle', () => {
  it('strips tagged brackets, accents and punctuation', () => {
    expect(normalizeTitle('Goodness Of God (Live)')).toBe('goodness of god');
    expect(normalizeTitle('Way Maker (feat. X)')).toBe('way maker');
    expect(normalizeTitle('Él Es Dios')).toBe('el es dios');
    expect(normalizeTitle('It Is Well (With My Soul)')).toBe('it is well with my soul');
  });
  it('strips Spotify style dash suffixes', () => {
    expect(normalizeTitle('Way Maker - Live')).toBe('way maker');
    expect(normalizeTitle('Amazing Grace - Remastered 2011')).toBe('amazing grace');
  });
  it('handles punctuation-only input', () => {
    expect(normalizeTitle('?!...')).toBe('');
  });
  it('strips Spanish live tags', () => {
    expect(normalizeTitle('Way Maker (En Vivo)')).toBe('way maker');
    expect(normalizeTitle('Way Maker - Ao Vivo')).toBe('way maker');
  });
  it('keeps non-Latin scripts and folds special letters', () => {
    expect(normalizeTitle('주님은 나의 목자')).toBe('주님은 나의 목자');
    expect(normalizeTitle('Бог Всемогущий')).toBe('бог всемогущий') // й kept: base letter is Cyrillic, so its breve is preserved;
    expect(normalizeTitle('नमस्ते दुनिया')).toBe('नमस्ते दुनिया');
    expect(normalizeTitle('สวัสดีชาวโลก (Live)')).toBe('สวัสดีชาวโลก');
    expect(normalizeName('Søren')).toBe('soren');
    expect(normalizeName('Łukasz Straße')).toBe('lukasz strasse');
  });
  it('normalizeName lowercases and strips accents', () => {
    expect(normalizeName('  José  González ')).toBe('jose gonzalez');
  });
});

describe('scoreCandidate', () => {
  it('exact title and artist in author scores high', () => {
    const t = track({ id: 'a', artists: ['Jenn Johnson'] });
    expect(scoreCandidate(song(), t, [])).toBeGreaterThanOrEqual(0.9);
  });
  it('right title, wrong artist lands in review range', () => {
    const s = scoreCandidate(song(), track({ id: 'a', artists: ['Someone Else'] }), []);
    expect(s).toBeLessThan(0.75);
    expect(s).toBeGreaterThanOrEqual(0.6);
  });
  it('unrelated title scores low', () => {
    const s = scoreCandidate(song(), track({ id: 'a', name: 'Totally Different Tune', artists: ['Someone Else'] }), []);
    expect(s).toBeLessThan(0.4);
  });
  it('non-Latin identical titles have full title similarity', () => {
    for (const title of ['주님은 나의 목자', 'Бог Всемогущий', 'नमस्ते दुनिया', 'สวัสดีชาวโลก']) {
      const s = scoreCandidate({ title, author: null }, track({ id: 'k', name: title, artists: ['X'] }), []);
      expect(s).toBeCloseTo(0.7);
    }
  });
  it('artist overlap is word-level, not substring', () => {
    const s = scoreCandidate(song({ author: 'Fred Hammond' }), track({ id: 'a', artists: ['Ed'] }), []);
    expect(s).toBeCloseTo(0.7);
    const t = scoreCandidate(song({ author: 'Ed Cash' }), track({ id: 'a', artists: ['Ed'] }), []);
    expect(t).toBeCloseTo(1);
  });
  it('hint title boosts and caps at 1', () => {
    const t = track({ id: 'a', name: 'Goodness of God', artists: ['X'] });
    const base = scoreCandidate(song({ title: 'GoG' }), t, []);
    const boosted = scoreCandidate(song({ title: 'GoG' }), t, ['Goodness of God (Live)']);
    expect(boosted).toBeGreaterThan(base);
    const full = scoreCandidate(song(), track({ id: 'b', artists: ['Jenn Johnson'] }), ['Goodness of God']);
    expect(full).toBeLessThanOrEqual(1);
  });
  it('does not throw on messy data', () => {
    expect(() => scoreCandidate(song({ author: null }), track({ id: 'a' }), [])).not.toThrow();
    expect(scoreCandidate(song({ title: '!!!', author: null }), track({ id: 'a' }), [])).toBeLessThan(0.4);
  });
  it('never uses popularity', () => {
    const src = readFileSync('src/server/matching/score.ts', 'utf8');
    expect(src).not.toMatch(/popularity/);
  });
});

describe('rankCandidates', () => {
  it('never returns explicit tracks, even when they score highest', () => {
    const tracks = [
      track({ id: 'e', artists: ['Jenn Johnson'], explicit: true }),
      track({ id: 'c', name: 'Goodness of God Instrumental Cover', artists: ['Other'], explicit: false }),
    ];
    const r = rankCandidates(song(), tracks, [], opts);
    expect(r.ranked.map((x) => x.track.id)).not.toContain('e');
  });
  it('fails closed when explicit flag is not strictly false', () => {
    const bad = { ...track({ id: 'u', artists: ['Jenn Johnson'] }), explicit: undefined } as unknown as SpotifyTrack;
    const r = rankCandidates(song(), [bad], [], opts);
    expect(r.ranked).toEqual([]);
    expect(r.needsReview).toBe('no_match');
  });
  it('all explicit gives no_match', () => {
    const r = rankCandidates(song(), [track({ id: 'e', explicit: true })], [], opts);
    expect(r).toEqual({ ranked: [], needsReview: 'no_match' });
  });
  it('empty tracks gives no_match', () => {
    expect(rankCandidates(song(), [], [], opts)).toEqual({ ranked: [], needsReview: 'no_match' });
  });
  it('clear winner has no review', () => {
    const r = rankCandidates(song(), [
      track({ id: 'a', artists: ['Jenn Johnson'] }),
      track({ id: 'b', name: 'Other Song', artists: ['Zed'] }),
    ], [], opts);
    expect(r.ranked[0]?.track.id).toBe('a');
    expect(r.needsReview).toBeNull();
  });
  it('low score gives low_confidence', () => {
    const r = rankCandidates(song(), [track({ id: 'a', artists: ['Nobody'] })], [], opts);
    expect(r.needsReview).toBe('low_confidence');
  });
  it('near-identical candidates by different artists give close_call', () => {
    const r = rankCandidates(song(), [
      track({ id: 'a', artists: ['Jenn Johnson'] }),
      track({ id: 'b', artists: ['Brian Johnson'] }),
    ], [], opts);
    expect(r.needsReview).toBe('close_call');
  });
  it('versions of the same recording are not a close call', () => {
    const r = rankCandidates(song(), [
      track({ id: 'a', artists: ['Jenn Johnson'] }),
      track({ id: 'b', artists: ['Jenn Johnson'], album: 'Other' }),
    ], [], opts);
    expect(r.needsReview).toBeNull();
  });
  it('close_call is evaluated before slicing to keep', () => {
    const r = rankCandidates(song(), [
      track({ id: 'a', artists: ['Jenn Johnson'] }),
      track({ id: 'b', artists: ['Brian Johnson'] }),
    ], [], { ...opts, keep: 0 });
    expect(r.ranked).toHaveLength(1);
    expect(r.needsReview).toBe('close_call');
  });
  it('realistic: live version by Bethel + Jenn Johnson matches cleanly', () => {
    const s = song({ author: 'Ed Cash, Jason Ingram, Ben Fielding, Brian Johnson, Jenn Johnson' });
    const live = track({ id: 'l', name: 'Goodness of God - Live', artists: ['Bethel Music', 'Jenn Johnson'] });
    expect(scoreCandidate(s, live, [])).toBeGreaterThanOrEqual(0.75);
    expect(rankCandidates(s, [live], [], opts).needsReview).toBeNull();
    const studio = track({ id: 's', name: 'Goodness of God', artists: ['Bethel Music', 'Jenn Johnson'] });
    expect(rankCandidates(s, [live, studio], [], opts).needsReview).toBeNull();
  });
  it('realistic: Way Maker by a different artist goes to low_confidence', () => {
    const s = song({ title: 'Way Maker', author: 'Osinachi Kalu Okoro Egbu' });
    const r = rankCandidates(s, [track({ id: 'w', name: 'Way Maker', artists: ['Leeland'] })], [], opts);
    expect(r.needsReview).toBe('low_confidence');
  });
  it('dedupes by id, sorts deterministically and keeps top N', () => {
    const tracks = ['d', 'c', 'b', 'a', 'a'].map((id) => track({ id, artists: ['Jenn Johnson'] }));
    const r = rankCandidates(song(), tracks, [], { ...opts, keep: 3 });
    expect(r.ranked.map((x) => x.track.id)).toEqual(['a', 'b', 'c']);
  });
  it('survives messy song data', () => {
    expect(() => rankCandidates(song({ author: null }), [track({ id: 'a' })], [], opts)).not.toThrow();
    const r = rankCandidates(song({ title: '?!', author: null }), [track({ id: 'a' })], [], opts);
    expect(r.needsReview).toBe('low_confidence');
  });
});

describe('searchQueries', () => {
  it('builds artist query, title query and hints', () => {
    expect(searchQueries(song(), ['Goodness Of God Live'])).toEqual([
      'track:"Goodness of God" artist:"Jenn Johnson"',
      '"Goodness of God"',
      '"Goodness Of God Live"',
    ]);
  });
  it('omits artist query when author is null and dedupes case-insensitively', () => {
    expect(searchQueries(song({ author: null }), ['GOODNESS OF GOD', 'Other'])).toEqual([
      '"Goodness of God"',
      '"Other"',
    ]);
  });
  it('strips double quotes inside values', () => {
    expect(searchQueries(song({ title: 'The "Name"', author: 'A "B" & C' }), [])[0]).toBe(
      'track:"The Name" artist:"A B"',
    );
  });
  it('handles and-separated authors', () => {
    expect(searchQueries(song({ author: 'Chris Tomlin and Louie Giglio' }), [])[0]).toBe(
      'track:"Goodness of God" artist:"Chris Tomlin"',
    );
  });
});

describe('arrangement name and video artist as artist hints', () => {
  const agbtc = song({ title: 'All Glory Be To Christ', author: 'Dustin Kensrue', arrangementName: 'Kings Kaleidoscope' });
  const kk = track({ id: 'kk', name: 'All Glory Be to Christ', artists: ['Kings Kaleidoscope'], album: 'Joy Has Dawned' });
  const video = 'All Glory Be To Christ - Kings Kaleidoscope';

  it('the arrangement name counts as an artist name', () => {
    expect(scoreCandidate(agbtc, kk, [])).toBeCloseTo(1);
    expect(scoreCandidate({ ...agbtc, arrangementName: null }, kk, [])).toBeCloseTo(0.7);
  });

  it.each(['Key of G', 'Live', 'Original Key', 'Kids', 'Youth', 'Band', 'Choir', 'Version', 'Cover', 'Default Arrangement', 'default', 'Original', 'Standard', 'Acoustic', 'Chart', 'Lead Sheet', 'Arrangement', 'Bb', 'C', 'F#m'])(
    'arrangement "%s" adds no artist', (name) => {
      expect(scoreCandidate({ ...agbtc, arrangementName: name }, kk, [])).toBeCloseTo(0.7);
    });

  it('the artist part of a video title counts as an artist name', () => {
    expect(scoreCandidate({ ...agbtc, arrangementName: null }, kk, [video])).toBeCloseTo(1);
    expect(scoreCandidate({ ...agbtc, arrangementName: null }, kk, ['Kings Kaleidoscope | All Glory Be To Christ'])).toBeCloseTo(1);
    expect(scoreCandidate({ ...agbtc, arrangementName: null }, kk, ['All Glory Be To Christ (Kings Kaleidoscope)'])).toBeCloseTo(1);
  });

  it('a video titled "<title> - <artist>" gives the hint boost', () => {
    const other = track({ id: 'o', name: 'All Glory Be to Christ', artists: ['Someone Else'] });
    const base = { ...agbtc, arrangementName: null, author: null };
    expect(scoreCandidate(base, other, [video])).toBeCloseTo(0.8);
    expect(scoreCandidate(base, other, [])).toBeCloseTo(0.7);
  });

  it('a video about another song supplies no artist', () => {
    expect(scoreCandidate({ ...agbtc, arrangementName: null }, kk, ['Other Song - Kings Kaleidoscope'])).toBeCloseTo(0.7);
  });

  it('searches gain "<title> <arrangement>" unless the arrangement is noise', () => {
    expect(searchQueries(agbtc, [])).toContain('All Glory Be To Christ Kings Kaleidoscope');
    expect(searchQueries({ ...agbtc, arrangementName: 'Default Arrangement' }, [])).not.toContain('All Glory Be To Christ Default Arrangement');
  });

  it('still never ranks an explicit track', () => {
    const r = rankCandidates(agbtc, [{ ...kk, explicit: true }], [video], opts);
    expect(r.ranked).toEqual([]);
  });

  it('two same-title tracks that both match the arrangement are a close call; so are two that neither matches', () => {
    const a = track({ id: 'a', name: 'All Glory Be to Christ', artists: ['Kings Kaleidoscope'] });
    const b = track({ id: 'b', name: 'All Glory Be to Christ', artists: ['Bethel'] });
    const both = { ...agbtc, author: null, arrangementName: 'Kings Kaleidoscope Bethel' };
    expect(rankCandidates(both, [a, b], [], opts).needsReview).toBe('close_call');
    const neither = { ...agbtc, author: null, arrangementName: null };
    expect(rankCandidates(neither, [a, b], [], { ...opts, threshold: 0.6 }).needsReview).toBe('close_call');
  });
});
