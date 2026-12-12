/** The bundled font list. Fonts are npm packages (fontsource), never loaded from the internet. */

export const FONT_IDS = [
  'inter',
  'source-sans-3',
  'montserrat',
  'nunito-sans',
  'source-serif-4',
  'newsreader',
  'lora',
  'playfair-display',
  'system',
] as const;

export type FontId = (typeof FONT_IDS)[number];

export interface FontInfo {
  label: string;
  kind: 'sans' | 'serif' | 'system';
  stack: string;
  labelTrack: string;
}

const TRACK = '0.14em';

export const FONTS: Record<FontId, FontInfo> = {
  inter: { label: 'Inter', kind: 'sans', stack: "'Inter Variable', Inter, system-ui, sans-serif", labelTrack: TRACK },
  'source-sans-3': {
    label: 'Source Sans 3',
    kind: 'sans',
    stack: "'Source Sans 3 Variable', 'Source Sans 3', system-ui, sans-serif",
    labelTrack: TRACK,
  },
  montserrat: {
    label: 'Montserrat',
    kind: 'sans',
    stack: "'Montserrat Variable', Montserrat, system-ui, sans-serif",
    labelTrack: '0.2em',
  },
  'nunito-sans': {
    label: 'Nunito Sans',
    kind: 'sans',
    stack: "'Nunito Sans Variable', 'Nunito Sans', system-ui, sans-serif",
    labelTrack: TRACK,
  },
  'source-serif-4': {
    label: 'Source Serif 4',
    kind: 'serif',
    stack: "'Source Serif 4 Variable', 'Source Serif 4', Georgia, serif",
    labelTrack: TRACK,
  },
  newsreader: {
    label: 'Newsreader',
    kind: 'serif',
    stack: "'Newsreader Variable', Newsreader, Georgia, serif",
    labelTrack: TRACK,
  },
  lora: { label: 'Lora', kind: 'serif', stack: "'Lora Variable', Lora, Georgia, serif", labelTrack: TRACK },
  'playfair-display': {
    label: 'Playfair Display',
    kind: 'serif',
    stack: "'Playfair Display Variable', 'Playfair Display', Georgia, serif",
    labelTrack: TRACK,
  },
  system: {
    label: 'The device’s own font',
    kind: 'system',
    stack: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    labelTrack: TRACK,
  },
};
