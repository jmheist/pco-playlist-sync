import type { Palette, ThemeEntry } from './model.js';

export const DEFAULT_THEME_ID = 'default';

function palette(
  background: string,
  text: string,
  accent: string,
  o: [page: string, surface: string, muted: string, line: string, topBar: string, topBarText: string, accentLine: string, kicker: string, primary: string, primaryText: string, buttonOutline: string],
): Palette {
  const [page, surface, muted, line, topBar, topBarText, accentLine, kicker, primary, primaryText, buttonOutline] = o;
  return {
    background,
    text,
    accent,
    overrides: { page, surface, text, muted, line, topBar, topBarText, accentLine, kicker, primary, primaryText, buttonOutline },
  };
}

export const BUILTIN_THEMES: readonly ThemeEntry[] = [
  {
    id: DEFAULT_THEME_ID,
    builtIn: true,
    theme: {
      name: 'Default',
      logo: { light: null, dark: null },
      colors: {
        light: palette('#faf9f6', '#1c1e23', '#1f6b57', [
          '#faf9f6', '#ffffff', '#5f636c', '#e4e1da', '#ffffff', '#1c1e23',
          '#1f6b57', '#1f6b57', '#1f6b57', '#ffffff', '#cfcbc2',
        ]),
        dark: palette('#14171c', '#e8eaee', '#5fbf9f', [
          '#14171c', '#1b1f26', '#9ca3b0', '#2c323c', '#1b1f26', '#e8eaee',
          '#5fbf9f', '#5fbf9f', '#5fbf9f', '#0d1f19', '#3a414d',
        ]),
      },
      fonts: { heading: 'source-serif-4', headingItalic: false, body: 'inter', label: 'inter' },
      corners: 'soft',
    },
  },
  {
    id: 'cornerstone',
    builtIn: true,
    theme: {
      name: 'Cornerstone Worship',
      logo: { light: null, dark: null },
      colors: {
        light: palette('#f5f2ec', '#0d0d0d', '#a88e5c', [
          '#f5f2ec', '#fffdf9', '#5d574d', '#ddd5c7', '#0d0d0d', '#e8e2d8',
          '#a08757', '#7d6638', '#0d0d0d', '#e8e2d8', '#bdb29e',
        ]),
        dark: palette('#0b0b0b', '#e8e2d8', '#c4a978', [
          '#0b0b0b', '#141312', '#a39b8e', '#2d2924', '#0b0b0b', '#e8e2d8',
          '#c4a978', '#c4a978', '#c4a978', '#0b0b0b', '#4a4339',
        ]),
      },
      fonts: { heading: 'newsreader', headingItalic: true, body: 'inter', label: 'montserrat' },
      corners: 'square',
    },
  },
];

export function builtinTheme(id: string): ThemeEntry | undefined {
  return BUILTIN_THEMES.find((e) => e.id === id);
}
