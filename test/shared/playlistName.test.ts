import { describe, expect, it } from 'vitest';
import {
  formatPlanDate,
  formatPlanDateRange,
  namePlanFrom,
  hasPlaceholders,
  MAX_PLAYLIST_NAME,
  nameProblem,
  placeholdersIn,
  renderName,
  stripPlaceholders,
} from '../../src/shared/playlistName.js';

const plan = { title: 'Member’s Event/Night of Prayer', date: '2026-12-13' };

describe('playlist name placeholders', () => {
  it('fills {plan-title} and {plan-date}, case-insensitively', () => {
    expect(renderName('{plan-title} – Event Setlist', plan)).toBe('Member’s Event/Night of Prayer – Event Setlist');
    expect(renderName('Setlist {PLAN-DATE}', plan)).toBe('Setlist Dec 13');
    expect(renderName('{plan-date}: {plan-title}', plan)).toBe('Dec 13: Member’s Event/Night of Prayer');
  });

  it('uses the date for {plan-title} when the plan has no title, as Planning Center shows it', () => {
    expect(renderName('{plan-title} – Setlist', { title: null, date: '2026-12-20' })).toBe('Dec 20 – Setlist');
    expect(renderName('{plan-title}', { title: '   ', date: '2026-01-04' })).toBe('Jan 4');
  });

  it('cuts names to Spotify’s 100 characters', () => {
    const out = renderName('{plan-title} – Setlist', { title: 'x'.repeat(150), date: '2026-12-13' });
    expect(out).toHaveLength(MAX_PLAYLIST_NAME);
    expect(out.endsWith('…')).toBe(true);
  });

  it('finds placeholder-like tokens but leaves other braces alone', () => {
    expect(placeholdersIn('{plan-title} {Plan-Date} {plan-name}')).toEqual(['plan-title', 'plan-date', 'plan-name']);
    expect(hasPlaceholders('Songs {for you} {}')).toBe(false);
    expect(renderName('Songs {for you}', plan)).toBe('Songs {for you}');
  });

  it('refuses unknown placeholders for every type, and any placeholder for a songbook', () => {
    expect(nameProblem('{plan-title} – Setlist', 'setlist')).toBeNull();
    expect(nameProblem('{plan-date}', 'plan')).toBeNull();
    expect(nameProblem('Plain name', 'songbook')).toBeNull();
    expect(nameProblem('{plan-name} – Setlist', 'setlist')).toMatchObject({
      code: 'name_placeholder_unknown',
      placeholder: 'plan-name',
      message: '{plan-name} isn’t a placeholder. Use {plan-title} or {plan-date}.',
    });
    expect(nameProblem('{plan-title} – Songbook', 'songbook')).toMatchObject({
      code: 'name_placeholder_not_allowed',
      message: 'Songbook playlists cover many plans, so {plan-title} can’t be used here. Remove it, or choose Setlist or Plans.',
    });
  });

  it('strips placeholders and tidies what is left', () => {
    expect(stripPlaceholders('{plan-title} – Songbook')).toBe('Songbook');
    expect(stripPlaceholders('Sunday – {plan-date} – Songbook')).toBe('Sunday – Songbook');
    expect(stripPlaceholders('Songbook ({plan-date})')).toBe('Songbook');
    expect(stripPlaceholders('{plan-title}')).toBe('');
  });

  it('formats a local day as "Mon D"', () => {
    expect(formatPlanDate('2026-12-13')).toBe('Dec 13');
    expect(formatPlanDate('not-a-day')).toBe('not-a-day');
  });
});

describe('plan date ranges', () => {
  it('formats ranges', () => {
    expect(formatPlanDateRange('2027-02-05', '2027-02-07')).toBe('Feb 5 – 7');
    expect(formatPlanDateRange('2027-01-30', '2027-02-01')).toBe('Jan 30 – Feb 1');
    expect(formatPlanDateRange('2026-12-30', '2027-01-02')).toBe('Dec 30 – Jan 2');
    expect(formatPlanDateRange('2027-02-06', '2027-02-06')).toBe('Feb 6');
  });
  it('renders {plan-date} as a range, {plan-title} as the first title', () => {
    const p = { title: 'Session 1', date: '2027-02-05', endDate: '2027-02-07' };
    expect(renderName('Winter Retreat – {plan-date}', p)).toBe('Winter Retreat – Feb 5 – 7');
    expect(renderName('Winter Retreat – {plan-title}', p)).toBe('Winter Retreat – Session 1');
  });
  it('namePlanFrom takes the earliest title and the min and max day', () => {
    expect(namePlanFrom([])).toBeNull();
    expect(namePlanFrom([{ title: 'A', date: '2027-02-05' }])).toEqual({ title: 'A', date: '2027-02-05' });
    expect(namePlanFrom([{ title: 'B', date: '2027-02-07' }, { title: 'A', date: '2027-02-05' }])).toEqual({ title: 'A', date: '2027-02-05', endDate: '2027-02-07' });
    expect(namePlanFrom([{ title: 'A', date: '2027-02-05' }, { title: 'B', date: '2027-02-05' }])).toEqual({ title: 'A', date: '2027-02-05' });
  });
  it('refuses {plan-title} on a Plans playlist with several plans only', () => {
    expect(nameProblem('{plan-title}', 'plan', 2)).toMatchObject({
      code: 'name_placeholder_not_allowed',
      placeholder: 'plan-title',
      message: 'This playlist has more than one plan, so {plan-title} can’t be used. Type the event’s name instead, for example “Winter Retreat – {plan-date}”.',
    });
    expect(nameProblem('{plan-title}', 'plan', 1)).toBeNull();
    expect(nameProblem('{plan-date}', 'plan', 3)).toBeNull();
  });
});
