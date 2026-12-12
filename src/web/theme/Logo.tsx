import { bestTextOn, type Hex } from '../../shared/theme/colors';
import type { ThemeEntry } from '../../shared/theme/model';

const MARK_PATH = 'M2 3l6 9M8 2l7 10M15 2l7 10M22 3l6 9M8 20l7-8 7 8';

export function AppMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 30 22" width="30" height="22" fill="none" stroke="var(--rule)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={MARK_PATH} />
    </svg>
  );
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 22" fill="none" stroke="#1f6b57" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${MARK_PATH}"/></svg>`;
export const APP_MARK_FAVICON = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

const svgDataUrl = (svg: string) => `data:image/svg+xml;base64,${btoa(svg)}`;
const bundled = import.meta.glob('./cornerstone/*.svg', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const bundledUrl = (name: string): string | undefined => {
  const svg = bundled[`./cornerstone/${name}.svg`];
  return svg ? svgDataUrl(svg) : undefined;
};

// Data URLs, not asset paths: the pre-paint boot cache only accepts a data:image favicon.
const cornerstoneDark = bundledUrl('logo-on-dark');
const cornerstoneLight = bundledUrl('logo-on-light');
const cornerstoneMark = bundledUrl('mark');

/** The Cornerstone files supplied with the app, as data URLs. Unset when the files are absent: the app mark shows. */
export const BUILTIN_LOGOS: Partial<Record<string, { light: string; dark: string }>> =
  cornerstoneDark && cornerstoneLight ? { cornerstone: { light: cornerstoneLight, dark: cornerstoneDark } } : {};

/** A small square icon for a built-in theme, for the browser tab. */
export const BUILTIN_FAVICONS: Partial<Record<string, string>> = cornerstoneMark ? { cornerstone: cornerstoneMark } : {};

/** The browser-tab icon: a built-in theme's own icon, otherwise its logo, otherwise null (the app mark). */
export function faviconFor(entry: ThemeEntry, bg: Hex): string | null {
  return (entry.builtIn ? BUILTIN_FAVICONS[entry.id] : undefined) ?? logoFor(entry, bg);
}

/** The logo to show on `bg`, or null to use the app mark. A dark background wants the dark variant. */
export function logoFor(entry: ThemeEntry, bg: Hex): string | null {
  const logos = entry.builtIn ? BUILTIN_LOGOS[entry.id] : entry.theme.logo;
  if (!logos) return null;
  const dark = bestTextOn(bg) === '#ffffff';
  return (dark ? (logos.dark ?? logos.light) : (logos.light ?? logos.dark)) || null;
}

/** True when the theme's logo already spells out its name (the bundled lockups), so the name needn't be drawn twice. */
export function logoCarriesName(entry: ThemeEntry | null): boolean {
  return !!entry && entry.builtIn && !!BUILTIN_LOGOS[entry.id];
}

export function BrandLogo({ entry, bg }: { entry: ThemeEntry | null; bg: Hex }) {
  const src = entry ? logoFor(entry, bg) : null;
  return src ? <img className={logoCarriesName(entry) ? 'brand-logo brand-logo-lockup' : 'brand-logo'} src={src} alt="" /> : <AppMark />;
}

/** The name shown beside the logo: the app's own for Default, otherwise the theme's. */
export function brandName(entry: ThemeEntry | null): string {
  return !entry || entry.id === 'default' ? 'PCO Playlist Sync' : entry.theme.name;
}
