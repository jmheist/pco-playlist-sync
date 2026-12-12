import { FONTS } from '../../shared/theme/fonts';
import { RADII, type ThemeData, type Tokens } from '../../shared/theme/model';

/** Every theme-driven CSS variable for one resolved mode. Status colours are fixed in CSS, not here. */
export function cssVarsFor(t: Tokens, theme: ThemeData): Record<string, string> {
  const { fonts, corners } = theme;
  return {
    '--paper': t.page,
    '--surface': t.surface,
    '--ink': t.text,
    '--muted': t.muted,
    '--line': t.line,
    '--bar': t.topBar,
    '--bar-ink': t.topBarText,
    '--bar-muted': t.topBarMuted,
    '--rule': t.accentLine,
    '--rule-ink': t.accentLineText,
    '--kicker-ink': t.kicker,
    '--accent': t.kicker,
    '--primary': t.primary,
    '--primary-ink': t.primaryText,
    '--accent-ink': t.primaryText,
    '--btn-line': t.buttonOutline,
    '--accent-soft': t.accentSoft,
    '--heading-font': FONTS[fonts.heading].stack,
    '--heading-style': fonts.headingItalic ? 'italic' : 'normal',
    '--heading-weight': fonts.headingItalic ? '400' : '600',
    '--sans': FONTS[fonts.body].stack,
    '--label-font': FONTS[fonts.label].stack,
    '--label-track': FONTS[fonts.label].labelTrack,
    '--radius-s': RADII[corners].s,
    '--radius-m': RADII[corners].m,
  };
}
