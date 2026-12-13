import { describe, expect, it } from 'vitest';
import { BUILTIN_FAVICONS, BUILTIN_LOGOS, faviconFor, logoFor } from '../../../src/web/theme/Logo';
import { builtinTheme } from '../../../src/shared/theme/builtins';
import type { ThemeEntry } from '../../../src/shared/theme/model';

const base = builtinTheme('default')!;
const custom = (logo: { light: string | null; dark: string | null }): ThemeEntry => ({
  id: 'mine',
  builtIn: false,
  theme: { ...base.theme, name: 'Mine', logo },
});

describe('logoFor', () => {
  const both = custom({ light: 'data:image/png;base64,LIGHT', dark: 'data:image/png;base64,DARK' });

  it('gives the dark variant on a dark background and the light one on a light background', () => {
    expect(logoFor(both, '#0d0d0d')).toBe('data:image/png;base64,DARK');
    expect(logoFor(both, '#f5f2ec')).toBe('data:image/png;base64,LIGHT');
  });

  it('falls back to the other variant, then to null', () => {
    expect(logoFor(custom({ light: 'data:image/png;base64,LIGHT', dark: null }), '#0d0d0d')).toBe('data:image/png;base64,LIGHT');
    expect(logoFor(custom({ light: null, dark: 'data:image/png;base64,DARK' }), '#f5f2ec')).toBe('data:image/png;base64,DARK');
    expect(logoFor(custom({ light: null, dark: null }), '#f5f2ec')).toBeNull();
  });

  it('shows the app mark for Default', () => {
    expect(logoFor(base, '#ffffff')).toBeNull();
  });
});

describe('the bundled Cornerstone logos', () => {
  const cornerstone = builtinTheme('cornerstone')!;
  const logos = BUILTIN_LOGOS.cornerstone!;

  it('are data URLs the boot cache accepts', () => {
    expect(logos).toBeDefined();
    for (const u of [logos.light, logos.dark, BUILTIN_FAVICONS.cornerstone!]) {
      expect(u).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/);
    }
  });

  it("give the on-dark file on Cornerstone light's black top bar", () => {
    expect(logoFor(cornerstone, '#0d0d0d')).toBe(logos.dark);
    expect(logoFor(cornerstone, '#f5f2ec')).toBe(logos.light);
    expect(logos.dark).not.toBe(logos.light);
  });

  it('use the gold mark as the browser-tab icon', () => {
    expect(faviconFor(cornerstone, '#f5f2ec')).toBe(BUILTIN_FAVICONS.cornerstone);
    expect(faviconFor(base, '#fff')).toBeNull();
  });
});
