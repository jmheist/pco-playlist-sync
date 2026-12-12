import { describe, expect, it } from 'vitest';
import { builtinTheme } from '../../../src/shared/theme/builtins';
import { ApiError } from '../../../src/web/api';
import { exportFileName, exportThemeJson, readThemeFile } from '../../../src/web/theme/themeFile';

describe('themeFile', () => {
  it('names the export file from the theme name', () => {
    expect(exportFileName('Youth Night!')).toBe('youth-night.pco-theme.json');
    expect(exportFileName('???')).toBe('theme.pco-theme.json');
    expect(exportFileName('a'.repeat(60))).toBe(`${'a'.repeat(40)}.pco-theme.json`);
  });

  it('writes the theme file as indented JSON with a trailing newline', () => {
    const json = exportThemeJson(builtinTheme('default')!.theme);
    expect(json.startsWith('{\n  "format": "pco-playlist-sync-theme",\n  "version": 1,')).toBe(true);
    expect(json.endsWith('}\n')).toBe(true);
  });

  it('reads a JSON file, and rejects anything else with invalid_theme_file', async () => {
    await expect(readThemeFile(new File(['{"a":1}'], 't.json'))).resolves.toEqual({ a: 1 });
    const err = await readThemeFile(new File(['not json'], 't.json')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('invalid_theme_file');
  });

  it('refuses a file over 1 MiB without reading it', async () => {
    const big = new File([new Uint8Array(1_048_577)], 'big.json');
    const err = await readThemeFile(big).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('invalid_theme_file');
  });
});
