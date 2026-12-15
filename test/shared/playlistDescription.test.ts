import { describe, expect, it } from 'vitest';
import { descriptionProblem, MAX_PLAYLIST_DESCRIPTION, renderDescription } from '../../src/shared/playlistDescription.js';

describe('descriptionProblem', () => {
  it('accepts plain text, placeholders on setlists and plans, and blank (use the default)', () => {
    expect(descriptionProblem('Songs for {plan-title} on {plan-date}', 'setlist')).toBeNull();
    expect(descriptionProblem('{plan-date}', 'plan')).toBeNull();
    expect(descriptionProblem('Our songbook', 'songbook')).toBeNull();
    expect(descriptionProblem('   ', 'songbook')).toBeNull();
    expect(descriptionProblem('', 'setlist')).toBeNull();
  });

  it('refuses more than 300 characters, counted before rendering', () => {
    expect(descriptionProblem('x'.repeat(MAX_PLAYLIST_DESCRIPTION), 'setlist')).toBeNull();
    expect(descriptionProblem('x'.repeat(MAX_PLAYLIST_DESCRIPTION + 1), 'setlist')).toMatch(/300/);
  });

  it('refuses placeholders on a songbook and unknown placeholders', () => {
    expect(descriptionProblem('For {plan-title}', 'songbook')).toMatch(/Songbook/);
    expect(descriptionProblem('For {plan-name}', 'setlist')).toMatch(/\{plan-name\} isn’t a placeholder/);
  });
});

describe('renderDescription', () => {
  const plan = { title: 'Night of Prayer', date: '2026-12-13' };

  it('fills the placeholders and trims', () => {
    expect(renderDescription('  Songs for {plan-title} ({plan-date})  ', plan)).toBe('Songs for Night of Prayer (Dec 13)');
    expect(renderDescription('{plan-date}', { title: null, date: '2026-12-13', endDate: '2026-12-20' })).toBe('Dec 13 – 20');
  });

  it('cuts a long result to 300 characters', () => {
    const out = renderDescription('{plan-title}', { title: 'x'.repeat(400), date: '2026-12-13' });
    expect(out).toHaveLength(MAX_PLAYLIST_DESCRIPTION);
    expect(out.endsWith('…')).toBe(true);
  });

  it('with no plan, takes the placeholders out', () => {
    expect(renderDescription('Songs for {plan-title}', null)).toBe('Songs for');
    expect(renderDescription('Just text', null)).toBe('Just text');
  });
});
