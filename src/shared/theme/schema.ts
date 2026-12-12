import { z } from 'zod';
import { FONT_IDS } from './fonts.js';
import { TOKEN_NAMES, type ThemeData } from './model.js';

export const MAX_THEME_NAME = 40;
export const MAX_CUSTOM_THEMES = 20;
export const MAX_LOGO_BYTES = 262_144;
export const THEME_FORMAT = 'pco-playlist-sync-theme';

const LOGO_RE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Decoded size of a base64 data URL: `base64Length * 3 / 4 - padding`. */
export function dataUrlBytes(url: string): number {
  const b64 = url.slice(url.indexOf(',') + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1f6b57')
  .transform((s) => s.toLowerCase());

const logo = z
  .string()
  .regex(LOGO_RE, 'The logo must be a PNG, JPEG, WebP or SVG data URL')
  .refine((s) => dataUrlBytes(s) <= MAX_LOGO_BYTES, 'The logo must be 256 KB or smaller')
  .nullable();

const palette = z.strictObject({
  background: hex,
  text: hex,
  accent: hex,
  overrides: z.partialRecord(z.enum(TOKEN_NAMES), hex).default({}),
});

const fontId = z.enum(FONT_IDS);

export const themeDataSchema = z.strictObject({
  name: z.string().trim().min(1).max(MAX_THEME_NAME),
  logo: z.strictObject({ light: logo, dark: logo }),
  colors: z.strictObject({ light: palette, dark: palette.nullable() }),
  fonts: z.strictObject({
    heading: fontId,
    headingItalic: z.boolean(),
    body: fontId,
    label: fontId,
  }),
  corners: z.enum(['square', 'soft', 'round']),
});

export const themeFileSchema = z.strictObject({
  format: z.literal(THEME_FORMAT),
  version: z.literal(1),
  ...themeDataSchema.shape,
});

export const customThemeSchema = themeDataSchema.extend({ id: z.string().regex(/^[a-z0-9-]{1,64}$/) });

export type ThemeFile = z.infer<typeof themeFileSchema>;
export type CustomTheme = z.infer<typeof customThemeSchema>;

export function toThemeFile(t: ThemeData): ThemeFile {
  return {
    format: THEME_FORMAT,
    version: 1,
    name: t.name,
    logo: { light: t.logo.light, dark: t.logo.dark },
    colors: {
      light: { ...t.colors.light, overrides: { ...t.colors.light.overrides } },
      dark: t.colors.dark ? { ...t.colors.dark, overrides: { ...t.colors.dark.overrides } } : null,
    },
    fonts: { ...t.fonts },
    corners: t.corners,
  };
}
