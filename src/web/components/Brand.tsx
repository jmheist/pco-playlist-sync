import { resolveTheme } from '../../shared/theme/model';
import { BrandLogo, brandName } from '../theme/Logo';
import { useTheme } from '../theme/ThemeProvider';

/** The logo and name for the current theme, drawn on the top bar or on the page. */
export function Brand({ on, as = 'name' }: { on: 'topBar' | 'page'; as?: 'name' | 'kicker' }) {
  const { entry, mode } = useTheme();
  const tokens = entry ? resolveTheme(entry.theme)[mode] : null;
  const bg = (on === 'topBar' ? tokens?.topBar : tokens?.page) ?? '#ffffff';
  const mark = (
    <>
      <BrandLogo entry={entry} bg={bg} />
      <span className={as === 'kicker' ? 'kicker brand-name' : 'brand-name'}>{brandName(entry)}</span>
    </>
  );
  return as === 'kicker' ? <div className="brand-lockup">{mark}</div> : mark;
}
