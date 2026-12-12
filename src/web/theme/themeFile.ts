import { toThemeFile } from '../../shared/theme/schema';
import type { ThemeData } from '../../shared/theme/model';
import { ApiError } from '../api';

export function exportFileName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `${base || 'theme'}.pco-theme.json`;
}

export function exportThemeJson(t: ThemeData): string {
  return JSON.stringify(toThemeFile(t), null, 2) + '\n';
}

/** Saves text as a file through a temporary download link. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The parsed JSON of a chosen file. A file that isn't JSON throws invalid_theme_file. */
export const MAX_THEME_FILE_BYTES = 1_048_576;

export async function readThemeFile(f: File): Promise<unknown> {
  if (f.size > MAX_THEME_FILE_BYTES) throw new ApiError(400, 'invalid_theme_file', 'Theme file is too large');
  try {
    return JSON.parse(await f.text()) as unknown;
  } catch {
    throw new ApiError(400, 'invalid_theme_file', 'Not a theme file');
  }
}
