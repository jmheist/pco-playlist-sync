import { describe, expect, it } from 'vitest';
import {
  foldTitle,
  MAX_PLANS,
  MAX_SKIP_WORD,
  MAX_SKIP_WORDS,
  normalizeSkipWords,
  skipReason,
  SkipWordsError,
  withoutSkipped,
  type SkipInput,
} from '../../src/shared/planSkip.js';

const base: SkipInput = { skippedPlanIds: new Set(), playlistWords: [], globalWords: [], pinnedPlanId: null };

describe('plan skip rules', () => {
  it('exports the limits', () => {
    expect([MAX_SKIP_WORDS, MAX_SKIP_WORD, MAX_PLANS]).toEqual([20, 50, 20]);
  });

  it('folds case and accents', () => {
    expect(foldTitle('Funérailles')).toBe('funerailles');
  });

  it('matches a word ignoring case and accents, reporting the word as written', () => {
    expect(skipReason({ id: '1', title: 'Funérailles – Smith' }, { ...base, globalWords: ['FUNERAILLES'] })).toEqual({
      kind: 'word',
      word: 'FUNERAILLES',
      scope: 'all',
    });
    expect(skipReason({ id: '1', title: 'FUNERAL – J. Smith' }, { ...base, globalWords: ['funeral'] })).toMatchObject({ kind: 'word' });
  });

  it('never skips a plan with no title by word', () => {
    expect(skipReason({ id: '1', title: null }, { ...base, globalWords: ['funeral'], playlistWords: ['x'] })).toBeNull();
  });

  it('skips one plan by id, from a Set or an array', () => {
    expect(skipReason({ id: '1', title: 'A' }, { ...base, skippedPlanIds: new Set(['1']) })).toEqual({ kind: 'plan' });
    expect(skipReason({ id: '1', title: 'A' }, { ...base, skippedPlanIds: ['1'] })).toEqual({ kind: 'plan' });
    expect(skipReason({ id: '2', title: 'A' }, { ...base, skippedPlanIds: ['1'] })).toBeNull();
  });

  it('never skips the pinned plan', () => {
    const input = { ...base, skippedPlanIds: ['1'], playlistWords: ['funeral'], globalWords: ['funeral'], pinnedPlanId: '1' };
    expect(skipReason({ id: '1', title: 'Funeral' }, input)).toBeNull();
  });

  it('prefers the one-plan skip, then playlist words, then global words', () => {
    const plan = { id: '1', title: 'Funeral Wedding' };
    expect(skipReason(plan, { ...base, skippedPlanIds: ['1'], playlistWords: ['wedding'] })).toEqual({ kind: 'plan' });
    expect(skipReason(plan, { ...base, playlistWords: ['wedding'], globalWords: ['funeral'] })).toEqual({
      kind: 'word',
      word: 'wedding',
      scope: 'playlist',
    });
  });

  it('normalizes skip words', () => {
    expect(normalizeSkipWords(['  ', 'Wedding', 'wedding ', 'Funeral'])).toEqual(['Wedding', 'Funeral']);
  });

  it('refuses too many or too long words', () => {
    const many = Array.from({ length: 21 }, (_, i) => `w${i}`);
    expect(() => normalizeSkipWords(many)).toThrow(SkipWordsError);
    expect(() => normalizeSkipWords(['x'.repeat(51)])).toThrow(expect.objectContaining({ code: 'skip_words_invalid' }));
    expect(() => normalizeSkipWords(['x'.repeat(50)])).not.toThrow();
  });

  it('withoutSkipped keeps the order', () => {
    const plans = [
      { id: 'a', title: 'One' },
      { id: 'b', title: 'Funeral' },
      { id: 'c', title: null },
      { id: 'd', title: 'Four' },
    ];
    expect(withoutSkipped(plans, { ...base, skippedPlanIds: ['d'], globalWords: ['funeral'] }).map((p) => p.id)).toEqual(['a', 'c']);
  });
});
