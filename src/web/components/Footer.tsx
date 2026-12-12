import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useTheme } from '../theme/ThemeProvider';
import type { ColorMode } from '../theme/storage';

export const REPORT_URL = 'https://github.com/jmheist/pco-playlist-sync/issues/new/choose';
export const HELP_URL = 'https://github.com/jmheist/pco-playlist-sync#readme';

const CHOICES: { value: ColorMode; label: string }[] = [
  { value: 'system', label: 'Match my computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** On every page, signed in or not: the version, where to report a problem, and the light or dark choice. */
export function Footer() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    staleTime: 5 * 60_000,
  });
  const { colorMode, setColorMode } = useTheme();
  return (
    <footer className="footer">
      <span>PCO Playlist Sync{health.data ? ` ${health.data.version}` : ''}</span>
      <a href={REPORT_URL} target="_blank" rel="noopener noreferrer">
        Report a problem or suggest an idea
      </a>
      <a href={HELP_URL} target="_blank" rel="noopener noreferrer">
        Help
      </a>
      <label className="footer-mode">
        Light or dark
        <select value={colorMode} onChange={(e) => setColorMode(e.target.value as ColorMode)}>
          {CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
    </footer>
  );
}
