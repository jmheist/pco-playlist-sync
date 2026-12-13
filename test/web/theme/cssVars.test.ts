import { describe, expect, it } from 'vitest';
import { builtinTheme } from '../../../src/shared/theme/builtins';
import { resolveTheme } from '../../../src/shared/theme/model';
import { cssVarsFor } from '../../../src/web/theme/cssVars';

const vars = (id: string, mode: 'light' | 'dark') => {
  const theme = builtinTheme(id)!.theme;
  return cssVarsFor(resolveTheme(theme)[mode], theme);
};

describe('cssVarsFor', () => {
  it('maps Default light', () => {
    const v = vars('default', 'light');
    expect(v['--paper']).toBe('#faf9f6');
    expect(v['--rule']).toBe('#1f6b57');
    expect(v['--heading-weight']).toBe('600');
    expect(v['--heading-style']).toBe('normal');
    expect(v['--radius-m']).toBe('8px');
    expect(v['--accent']).toBe(v['--kicker-ink']);
    expect(v['--accent-ink']).toBe(v['--primary-ink']);
    expect(v['--ok']).toBeUndefined();
  });

  it('maps Cornerstone light', () => {
    const v = vars('cornerstone', 'light');
    expect(v['--bar']).toBe('#0d0d0d');
    expect(v['--heading-style']).toBe('italic');
    expect(v['--heading-weight']).toBe('400');
    expect(v['--label-track']).toBe('0.2em');
    expect(v['--radius-m']).toBe('2px');
    expect(v['--heading-font']).toContain('Newsreader');
    expect(v['--bar-muted']).toBeTruthy();
    expect(v['--rule-ink']).toBeTruthy();
    expect(v['--accent-soft']).toBeTruthy();
  });
});
