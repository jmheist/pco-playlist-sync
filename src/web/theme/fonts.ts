import type { FontId } from '../../shared/theme/fonts';
import type { ThemeFonts } from '../../shared/theme/model';

type Loader = { normal: () => Promise<unknown>; italic?: () => Promise<unknown> };
type Loaders = Record<Exclude<FontId, 'system'>, Loader>;

/** Bundled fontsource packages, imported on demand so only the fonts a theme uses are fetched (from this server). */
export const FONT_LOADERS: Loaders = {
  inter: { normal: () => import('@fontsource-variable/inter/index.css'), italic: () => import('@fontsource-variable/inter/wght-italic.css') },
  'source-sans-3': {
    normal: () => import('@fontsource-variable/source-sans-3/index.css'),
    italic: () => import('@fontsource-variable/source-sans-3/wght-italic.css'),
  },
  montserrat: {
    normal: () => import('@fontsource-variable/montserrat/index.css'),
    italic: () => import('@fontsource-variable/montserrat/wght-italic.css'),
  },
  'nunito-sans': {
    normal: () => import('@fontsource-variable/nunito-sans/index.css'),
    italic: () => import('@fontsource-variable/nunito-sans/wght-italic.css'),
  },
  'source-serif-4': {
    normal: () => import('@fontsource-variable/source-serif-4/index.css'),
    italic: () => import('@fontsource-variable/source-serif-4/wght-italic.css'),
  },
  newsreader: {
    normal: () => import('@fontsource-variable/newsreader/index.css'),
    italic: () => import('@fontsource-variable/newsreader/wght-italic.css'),
  },
  lora: { normal: () => import('@fontsource-variable/lora/index.css'), italic: () => import('@fontsource-variable/lora/wght-italic.css') },
  'playfair-display': {
    normal: () => import('@fontsource-variable/playfair-display/index.css'),
    italic: () => import('@fontsource-variable/playfair-display/wght-italic.css'),
  },
};

const loaded = new Set<string>();

function once(key: string, load: (() => Promise<unknown>) | undefined): Promise<unknown> {
  if (!load || loaded.has(key)) return Promise.resolve();
  loaded.add(key);
  return load().catch(() => loaded.delete(key));
}

/** Loads each distinct font once; the italic file only for the heading font when the theme asks for italic headings. */
export async function loadThemeFonts(f: ThemeFonts, loaders: Loaders = FONT_LOADERS): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  for (const id of new Set([f.heading, f.body, f.label])) {
    if (id === 'system') continue;
    jobs.push(once(`${id}`, loaders[id]?.normal));
  }
  if (f.headingItalic && f.heading !== 'system') jobs.push(once(`${f.heading}:italic`, loaders[f.heading]?.italic));
  await Promise.all(jobs);
}
