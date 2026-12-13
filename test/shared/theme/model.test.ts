import { describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from '../../../src/shared/theme/builtins.js';
import {
  RADII,
  TOKEN_NAMES,
  contrastWarnings,
  darkPaletteFrom,
  deriveTokens,
  resolveTheme,
  type Palette,
  type ThemeData,
} from '../../../src/shared/theme/model.js';

const light: Palette = { background: '#fbf7f2', text: '#1d1a1b', accent: '#7a2e3a', overrides: {} };

function theme(over: Partial<ThemeData> = {}): ThemeData {
  return {
    name: 'T',
    logo: { light: null, dark: null },
    colors: { light, dark: null },
    fonts: { heading: 'newsreader', headingItalic: true, body: 'inter', label: 'montserrat' },
    corners: 'soft',
    ...over,
  };
}

describe('model', () => {
  it('lists the 12 tokens in order and the radii', () => {
    expect(TOKEN_NAMES).toEqual([
      'page', 'surface', 'text', 'muted', 'line', 'topBar', 'topBarText',
      'accentLine', 'kicker', 'primary', 'primaryText', 'buttonOutline',
    ]);
    expect(RADII).toEqual({
      square: { s: '2px', m: '2px' },
      soft: { s: '6px', m: '8px' },
      round: { s: '10px', m: '14px' },
    });
  });

  it('derives every token from three colours', () => {
    expect(deriveTokens(light)).toEqual({
      page: '#fbf7f2',
      surface: '#fefdfb',
      text: '#1d1a1b',
      muted: '#605c5c',
      line: '#e0dcd8',
      buttonOutline: '#cfcbc7',
      topBar: '#fefdfb',
      topBarText: '#1d1a1b',
      accentLine: '#7a2e3a',
      kicker: '#7a2e3a',
      primary: '#7a2e3a',
      primaryText: '#ffffff',
      topBarMuted: '#615e5e',
      accentLineText: '#ffffff',
      accentSoft: '#ecdfdc',
    });
  });

  it('works out the dark palette from the light one', () => {
    const dark = darkPaletteFrom(light);
    expect(dark).toEqual({ background: '#100e0f', text: '#fbf7f2', accent: '#a26d75', overrides: {} });
    expect(deriveTokens(dark).surface).toBe('#191718');
  });

  it('an override replaces only its token; light overrides do not reach the derived dark', () => {
    const base = deriveTokens(light);
    const t = deriveTokens({ ...light, overrides: { kicker: '#112233' } });
    expect(t.kicker).toBe('#112233');
    expect({ ...t, kicker: base.kicker }).toEqual(base);

    const r = resolveTheme(theme({ colors: { light: { ...light, overrides: { kicker: '#112233' } }, dark: null } }));
    expect(r.light.kicker).toBe('#112233');
    expect(r.dark.kicker).not.toBe('#112233');
  });

  it('derived values follow overrides', () => {
    const t = deriveTokens({ ...light, overrides: { accentLine: '#000000', topBar: '#ffffff' } });
    expect(t.accentLineText).toBe('#ffffff');
    expect(t.accentSoft).toBe('#ddd9d5');
  });

  it('built-in themes have no contrast warnings', () => {
    for (const e of BUILTIN_THEMES) expect(contrastWarnings(resolveTheme(e.theme))).toEqual([]);
  });

  it('accent that cannot be told from the background gives the black extreme and warns', () => {
    const t = theme({ colors: { light: { background: '#ffffff', text: '#000000', accent: '#ffffff', overrides: {} }, dark: null } });
    const r = resolveTheme(t);
    expect(r.light.kicker).toBe('#000000');
    const w = contrastWarnings(r);
    expect(w.some((x) => x.id === 'accent-line' && x.mode === 'light')).toBe(true);
  });

  it('words the dark accent warning exactly', () => {
    const t = theme({
      colors: {
        light,
        dark: { background: '#100e0f', text: '#fbf7f2', accent: '#7a2e3a', overrides: { kicker: '#7a2e3a' } },
      },
    });
    const w = contrastWarnings(resolveTheme(t)).find((x) => x.id === 'kicker-page' && x.mode === 'dark');
    expect(w?.target).toBe(4.5);
    expect(w?.message).toBe(
      'The accent is hard to read as text on the dark version (2.0 : 1). Try a lighter accent, or set the dark accent under Fine-tune.',
    );
  });

  it('uses the light advice for the light kicker and generic advice elsewhere', () => {
    const t = theme({ colors: { light: { ...light, overrides: { kicker: '#f0e0e0', muted: '#f0e0e0' } }, dark: null } });
    const w = contrastWarnings(resolveTheme(t));
    expect(w.find((x) => x.id === 'kicker-page')?.message).toMatch(/Try a darker accent, or set the light accent under Fine-tune\.$/);
    expect(w.find((x) => x.id === 'muted-page')?.message).toMatch(
      /^The muted text is hard to read on the page on the light version \(\d+\.\d : 1\)\. Try colours further apart, or set them under Fine-tune\.$/,
    );
  });
});
