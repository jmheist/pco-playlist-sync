import { bestTextOn, contrast, ensureContrast, formatRatio, luminance, mix, type Hex } from './colors.js';
import type { FontId } from './fonts.js';

export const TOKEN_NAMES = [
  'page',
  'surface',
  'text',
  'muted',
  'line',
  'topBar',
  'topBarText',
  'accentLine',
  'kicker',
  'primary',
  'primaryText',
  'buttonOutline',
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

/** The 12 overridable colours plus three that are always derived. */
export type Tokens = Record<TokenName, Hex> & { topBarMuted: Hex; accentLineText: Hex; accentSoft: Hex };

export interface Palette {
  background: Hex;
  text: Hex;
  accent: Hex;
  overrides: Partial<Record<TokenName, Hex>>;
}

export type Corners = 'square' | 'soft' | 'round';

export interface ThemeFonts {
  heading: FontId;
  headingItalic: boolean;
  body: FontId;
  label: FontId;
}

export interface ThemeData {
  name: string;
  logo: { light: string | null; dark: string | null };
  colors: { light: Palette; dark: Palette | null };
  fonts: ThemeFonts;
  corners: Corners;
}

export interface ThemeEntry {
  id: string;
  builtIn: boolean;
  theme: ThemeData;
}

export const RADII: Record<Corners, { s: string; m: string }> = {
  square: { s: '2px', m: '2px' },
  soft: { s: '6px', m: '8px' },
  round: { s: '10px', m: '14px' },
};

export function deriveTokens(p: Palette): Tokens {
  const B = p.background;
  const T = p.text;
  const A = p.accent;
  const surface = luminance(B) > luminance(T) ? mix(B, '#ffffff', 0.7) : mix(B, T, 0.04);
  const base: Record<TokenName, Hex> = {
    page: B,
    surface,
    text: T,
    muted: ensureContrast(mix(T, B, 0.3), B),
    line: mix(B, T, 0.12),
    topBar: surface,
    topBarText: T,
    accentLine: A,
    kicker: ensureContrast(A, B),
    primary: A,
    primaryText: bestTextOn(A),
    buttonOutline: mix(B, T, 0.2),
  };
  const t = { ...base, ...p.overrides };
  return {
    ...t,
    topBarMuted: mix(t.topBarText, t.topBar, 0.3),
    accentLineText: bestTextOn(t.accentLine),
    accentSoft: mix(t.page, t.accentLine, 0.12),
  };
}

/** The dark version when a theme has none of its own. Light overrides never carry over. */
export function darkPaletteFrom(light: Palette): Palette {
  const background = mix(light.text, '#000000', 0.45);
  return {
    background,
    text: light.background,
    accent: ensureContrast(light.accent, background),
    overrides: {},
  };
}

export function resolveTheme(t: ThemeData): { light: Tokens; dark: Tokens } {
  return {
    light: deriveTokens(t.colors.light),
    dark: deriveTokens(t.colors.dark ?? darkPaletteFrom(t.colors.light)),
  };
}

export interface ContrastWarning {
  id: string;
  mode: 'light' | 'dark';
  ratio: number;
  target: number;
  message: string;
}

const GENERIC_ADVICE = 'Try colours further apart, or set them under Fine-tune.';

interface Check {
  id: string;
  fg: (t: Tokens) => Hex;
  bg: (t: Tokens) => Hex;
  target: number;
  subject: string;
  context: string;
}

const CHECKS: readonly Check[] = [
  { id: 'text-page', fg: (t) => t.text, bg: (t) => t.page, target: 4.5, subject: 'text', context: 'on the page' },
  { id: 'text-surface', fg: (t) => t.text, bg: (t) => t.surface, target: 4.5, subject: 'text', context: 'on cards' },
  { id: 'muted-page', fg: (t) => t.muted, bg: (t) => t.page, target: 4.5, subject: 'muted text', context: 'on the page' },
  { id: 'kicker-page', fg: (t) => t.kicker, bg: (t) => t.page, target: 4.5, subject: 'accent', context: 'as text' },
  {
    id: 'primary',
    fg: (t) => t.primaryText,
    bg: (t) => t.primary,
    target: 4.5,
    subject: 'button text',
    context: 'on primary buttons',
  },
  {
    id: 'top-bar',
    fg: (t) => t.topBarText,
    bg: (t) => t.topBar,
    target: 4.5,
    subject: 'top bar text',
    context: 'on the top bar',
  },
  {
    id: 'accent-line',
    fg: (t) => t.accentLine,
    bg: (t) => t.page,
    target: 3,
    subject: 'accent line',
    context: 'against the page',
  },
];

export function contrastWarnings(r: { light: Tokens; dark: Tokens }): ContrastWarning[] {
  const out: ContrastWarning[] = [];
  for (const mode of ['light', 'dark'] as const) {
    const tokens = r[mode];
    for (const c of CHECKS) {
      const ratio = contrast(c.fg(tokens), c.bg(tokens));
      if (ratio >= c.target) continue;
      const advice =
        c.id === 'kicker-page'
          ? `Try a ${mode === 'light' ? 'darker' : 'lighter'} accent, or set the ${mode} accent under Fine-tune.`
          : GENERIC_ADVICE;
      out.push({
        id: c.id,
        mode,
        ratio,
        target: c.target,
        message: `The ${c.subject} is hard to read ${c.context} on the ${mode} version (${formatRatio(ratio)} : 1). ${advice}`,
      });
    }
  }
  return out;
}
