import { describe, expect, it } from 'vitest';
import { BUILTIN_THEMES, DEFAULT_THEME_ID, builtinTheme } from '../../../src/shared/theme/builtins.js';
import {
  MAX_LOGO_BYTES,
  THEME_FORMAT,
  customThemeSchema,
  dataUrlBytes,
  themeFileSchema,
  toThemeFile,
} from '../../../src/shared/theme/schema.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function file(): Loose {
  return {
    format: 'pco-playlist-sync-theme',
    version: 1,
    name: 'Youth Night',
    logo: { light: PNG, dark: null },
    colors: {
      light: { background: '#fbf7f2', text: '#1d1a1b', accent: '#7a2e3a', overrides: {} },
      dark: null,
    },
    fonts: { heading: 'newsreader', headingItalic: true, body: 'inter', label: 'montserrat' },
    corners: 'soft',
  };
}

const bad = (mutate: (f: Loose) => void) => {
  const f = file();
  mutate(f);
  return themeFileSchema.safeParse(f).success;
};

function pngOfBytes(n: number): string {
  // n decoded bytes => base64 of n zero bytes
  return `data:image/png;base64,${Buffer.alloc(n).toString('base64')}`;
}

describe('theme file schema', () => {
  it('accepts the spec example', () => {
    expect(themeFileSchema.safeParse(file()).success).toBe(true);
    expect(THEME_FORMAT).toBe('pco-playlist-sync-theme');
  });

  it('refuses anything but a small image data URL', () => {
    expect(bad((f) => (f.logo.light = 'https://example.com/a.png'))).toBe(false);
    expect(bad((f) => (f.logo.dark = 'data:text/html;base64,PHNjcmlwdD4='))).toBe(false);
    expect(bad((f) => (f.logo.light = pngOfBytes(MAX_LOGO_BYTES)))).toBe(true);
    expect(bad((f) => (f.logo.light = pngOfBytes(MAX_LOGO_BYTES + 1)))).toBe(false);
    expect(dataUrlBytes(pngOfBytes(262_145))).toBe(262_145);
    expect(dataUrlBytes(pngOfBytes(10))).toBe(10);
    expect(dataUrlBytes(pngOfBytes(11))).toBe(11);
  });

  it('is strict about keys, version, name and fonts', () => {
    expect(bad((f) => (f.extra = 1))).toBe(false);
    expect(bad((f) => (f.fonts.extra = 1))).toBe(false);
    expect(bad((f) => (f.colors.light.extra = 1))).toBe(false);
    expect(bad((f) => (f.version = 2))).toBe(false);
    expect(bad((f) => (f.format = 'x'))).toBe(false);
    expect(bad((f) => (f.name = 'x'.repeat(41)))).toBe(false);
    expect(bad((f) => (f.name = 'x'.repeat(40)))).toBe(true);
    expect(bad((f) => (f.name = '    '))).toBe(false);
    expect(bad((f) => (f.fonts.body = 'comic-sans'))).toBe(false);
    expect(bad((f) => (f.corners = 'pointy'))).toBe(false);
    expect(bad((f) => (f.colors.light.overrides = { notAToken: '#000000' }))).toBe(false);
  });

  it('trims the name, lower-cases hex and defaults overrides', () => {
    const f = file();
    f.name = '  Youth Night  ';
    f.colors.light.accent = '#ABCDEF';
    f.colors.light.overrides = { kicker: '#ABCDEF' };
    const r = themeFileSchema.parse(f);
    expect(r.name).toBe('Youth Night');
    expect(r.colors.light.accent).toBe('#abcdef');
    expect(r.colors.light.overrides.kicker).toBe('#abcdef');
    delete f.colors.light.overrides;
    expect(themeFileSchema.parse(f).colors.light.overrides).toEqual({});
  });

  it('custom themes need a safe id', () => {
    const { format, version, ...data } = file();
    void format; void version;
    expect(customThemeSchema.safeParse({ ...data, id: 'youth-night-2' }).success).toBe(true);
    expect(customThemeSchema.safeParse({ ...data, id: 'Bad Id' }).success).toBe(false);
    expect(customThemeSchema.safeParse({ ...data, id: 'a'.repeat(65) }).success).toBe(false);
    expect(customThemeSchema.safeParse(data).success).toBe(false);
  });

  it('round-trips both built-ins through toThemeFile', () => {
    for (const e of BUILTIN_THEMES) {
      const out = toThemeFile(e.theme);
      expect(out.format).toBe(THEME_FORMAT);
      expect(out.version).toBe(1);
      expect(themeFileSchema.parse(out)).toEqual(out);
    }
  });

  it('has Default first, then Cornerstone', () => {
    expect(BUILTIN_THEMES.map((e) => e.id)).toEqual(['default', 'cornerstone']);
    expect(DEFAULT_THEME_ID).toBe('default');
    expect(builtinTheme('cornerstone')?.theme.name).toBe('Cornerstone Worship');
    expect(builtinTheme('nope')).toBeUndefined();
    expect(BUILTIN_THEMES.every((e) => e.builtIn)).toBe(true);
  });
});
