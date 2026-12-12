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

/** Filled in by Task 9 with the bundled Cornerstone files. */
export const BUILTIN_LOGOS: Partial<Record<string, { light: string; dark: string }>> = {};

/** The logo to show on `bg`, or null to use the app mark. A dark background wants the dark variant. */
export function logoFor(entry: ThemeEntry, bg: Hex): string | null {
  const logos = entry.builtIn ? BUILTIN_LOGOS[entry.id] : entry.theme.logo;
  if (!logos) return null;
  const dark = bestTextOn(bg) === '#ffffff';
  return (dark ? (logos.dark ?? logos.light) : (logos.light ?? logos.dark)) || null;
}

export function BrandLogo({ entry, bg }: { entry: ThemeEntry; bg: Hex }) {
  const src = logoFor(entry, bg);
  return src ? <img className="brand-logo" src={src} alt="" /> : <AppMark />;
}
